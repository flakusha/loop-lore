#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 333

/**
 * i18n static-key gate — extracts all t("...") call sites from src/ and
 * packages/ and
 * asserts each key exists in en.json. BLOCKING: t() returns the raw dotted
 * key on miss, so a missing catalog entry means users see key paths.
 *
 * Extraction rule: collect first-argument string literals from t() calls.
 * Reject literals adjacent to '+' (dynamic concatenation) and template
 * literals with ${} (not static). Ternary branches are both static keys.
 * Reject human-readable first-argument literals: t() takes catalog keys, not prose.
 * Reject any other sole first-argument literal too (e.g. t("pinnedMessages")):
 * a bare token is not a catalog key and would render raw. Comment bodies are
 * blanked before extraction, so a placeholder literal inside a comment is
 * not reported.
 *
 * Usage: bun run scripts/check/i18n-keys.mjs
 *
 * Exit codes: 0 all keys resolve, 1 missing keys found.
 *
 * Runtime registry check: every command in the live assistant registry must
 * resolve to a commands.<name> key, so the command palette never renders a
 * raw key as its description. Runs against the runtime registry (loop-built
 * registerCommand calls included), not a static source scan — the static
 * extractor skips template/concatenated keys and can never see these.
 */
import { existsSync, readdirSync, readFileSync, } from "node:fs";
import { join, relative, } from "node:path";
// Shared helpers live in the sibling gates: flatten is exported by the
// dead-key gate, and the dynamic-family table/parsers by the families module
// (the scanner resolves template-literal first arguments against it).
import { flatten, } from "./i18n-dead-keys.mjs";
import { DYNAMIC_FAMILIES, familyCheckReport, } from "./i18n-dynamic-families.mjs";
import {
  gateFindingLines,
  markerAbove,
  markerHasReason,
  reasonlessReport,
  unkeyedCommandLines,
} from "./i18n-dynamic-markers.mjs";
import { matchFamily, parseTemplateArg, } from "./i18n-template-args.mjs";
import { findCallSites, firstArgEnd, } from "./i18n-keys-lexer.mjs";

// TODO(env): bun-only — import.meta.dir is bun-specific. Add node shim when node target lands.
const PROJECT_ROOT = import.meta.dir.replace(/\/scripts\/check$/, "",);
const SRC_DIR = join(PROJECT_ROOT, "src",);
const PACKAGES_DIR = join(PROJECT_ROOT, "packages",);
const EN_JSON = join(PROJECT_ROOT, "src", "public", "locales", "en.json",);
// Bare i18n-dynamic-key markers (no reason) are tolerated for ONE CYCLE;
// flip this to "error" to make them blocking failures.
const REASONLESS_MARKER_MODE = "warn"; // "warn" | "error"

// flatten() is shared with the dead-key gate (imported above); the gate
// wraps its string[] result in a Set at the use site.

// markerAbove / markerHasReason / the bare-marker report live in the
// sibling i18n-dynamic-markers.mjs (imported above).

/** Recursively collect source files. */
function collectFiles(dir,) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true, },)) {
    const full = join(dir, entry.name,);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "__tests__") { continue; }
      out.push(...collectFiles(full,),);
    } else if (/\.(ts|tsx|html|js|jsx)$/.test(entry.name,)) {
      // Skip test files — they intentionally use fake keys as fixtures
      if (/\.test\.(ts|tsx|js|jsx)$/.test(entry.name,)) { continue; }
      out.push(full,);
    }
  }
  return out;
}
/** @param key - candidate first-argument literal
 *  @returns {boolean} whether it reads as human text rather than a key token */
function isHumanReadable(key,) {
  return key.length > 0 && (/\s/.test(key,) || /^[A-Z]/.test(key,) || /[.!?:,]/.test(key,));
}

/**
 * Blank out comment bodies so a t() call inside a comment is not a call
 * site. Offsets and newlines are preserved, so line numbers stay accurate.
 * HTML files use HTML comments; TS/JS files use line and block comments,
 * and string literals are skipped so a comment marker inside a string stays
 * untouched.
 * @param text - source text
 * @param isHtml - whether the file is HTML
 * @returns {string}
 */
function maskComments(text, isHtml,) {
  const chars = text.split("",);
  const blank = (from, to,) => {
    for (let k = from; k < to && k < chars.length; k++) {
      if (chars[k] !== "\n") { chars[k] = " "; }
    }
  };
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (isHtml && text.startsWith("<!--", i,)) {
      const end = text.indexOf("-->", i + 4,);
      const stop = end === -1 ? chars.length : end + 3;
      blank(i, stop,);
      i = stop;
      continue;
    }
    if (!isHtml && ch === "/" && chars[i + 1] === "/") {
      const end = text.indexOf("\n", i,);
      const stop = end === -1 ? chars.length : end;
      blank(i, stop,);
      i = stop;
      continue;
    }
    if (!isHtml && ch === "/" && chars[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2,);
      const stop = end === -1 ? chars.length : end + 2;
      blank(i, stop,);
      i = stop;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      // Skip the string literal so a comment marker inside it is not a comment.
      const quote = ch;
      i++;
      while (i < chars.length) {
        if (chars[i] === "\\") {
          i += 2;
          continue;
        }
        if (chars[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    i++;
  }
  return chars.join("",);
}

/**
 * Extract static t() keys and human-readable literals from source text.
 * Returns array of { key|literal, file, line }.
 */
function extractKeys(text, file,) {
  const results = [];
  // Unquoted identifier/member-expression first arguments (e.g. t(chats.foo))
  // are only a bug in UI surfaces where t() is the translator; elsewhere
  // t() may be an unrelated local function taking variables.
  const relPath = relative(SRC_DIR, file,);
  const flagUnquoted = relPath.startsWith("components/",) ||
    relPath.startsWith("views/",) ||
    relPath.startsWith("frontend/",);
  // Comment bodies are blanked first: a t() call inside a doc comment is
  // not a call site, and its placeholder literal must not be reported.
  const isHtml = file.endsWith(".html",);
  const masked = maskComments(text, isHtml,);
  // Raw lines back the i18n-dynamic-key allow-list marker: comment bodies are
  // masked above, so the marker is read from the unmasked source. It may sit
  // on the call line or on the line directly above it (HTML attributes
  // cannot carry trailing comments).
  const rawLines = text.split("\n",);
  // Newline offsets of the masked text, so a match position maps to a line
  // number (maskComments preserves newlines).
  const lineStarts = [0,];
  for (let s = masked.indexOf("\n",); s !== -1; s = masked.indexOf("\n", s + 1,)) {
    lineStarts.push(s + 1,);
  }
  const lineIndexAt = (pos,) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= pos) { lo = mid; }
      else { hi = mid - 1; }
    }
    return lo;
  };
  // Scan the whole masked text so a t() call whose argument closes on a
  // later line is still extracted (multi-line call sites). The lexer
  // (i18n-keys-lexer.mjs) keeps string/template context, so a t( inside a
  // string or template literal is text, not a call, and an apostrophe in a
  // backtick template cannot flip string state for the rest of the file.
  // Each call scan is bounded to a window of lines: a call whose argument
  // does not close within it is reported unterminated (hard fail) instead
  // of silently swallowing every later call site in the file.
  const callWindow = 12;
  const windowFor = (open,) => {
    const line = lineIndexAt(open,);
    // Exclusive limit at the START of line+callWindow+1, so the closing
    // paren on line+callWindow itself stays inside the window.
    return lineStarts[line + callWindow + 1] ?? masked.length;
  };
  for (const site of findCallSites(masked, windowFor, isHtml,)) {
    const i = lineIndexAt(site.start,);
    if (!site.closed) {
      results.push({ unterminated: true, file: relPath, line: i + 1, },);
      continue;
    }
    const argSpan = masked.slice(site.open + 1, site.end - 1,);
    const firstArgLimit = firstArgEnd(argSpan,);
    // The whole first argument, verbatim: a single literal here is a bare
    // token that is not a dot-namespaced catalog key.
    const firstArgText = argSpan.slice(0, firstArgLimit,).trim();
    // Unquoted identifier or member expression (t(chats.foo) / t(key)): in
    // UI surfaces this renders the raw identifier, never a translated
    // string. Template literals and call expressions stay out: they are
    // deliberate dynamic-key sites.
    const dynamicKeyAllowed = rawLines[i]?.includes("i18n-dynamic-key",) ||
      rawLines[i - 1]?.includes("i18n-dynamic-key",) ||
      // In HTML a well-formed marker cannot sit inside a start tag, so the
      // marker counts anywhere between the call and the nearest line that
      // closes a tag — inside the enclosing start tag's attribute list or in
      // the comment block immediately before the element — but never across
      // an element boundary. TS keeps the two-line rule above.
      (file.endsWith(".html",) && markerAbove(rawLines, i,));
    // Whole-template-literal first argument: resolved against the dynamic
    // family table (scripts/check/i18n-dynamic-families.mjs); a marker also
    // exempts the site. Anything else is an unresolvable dynamic key:
    // reported, never silently skipped.
    if (firstArgText.startsWith("`",) && firstArgText.endsWith("`",)) {
      const parsed = parseTemplateArg(firstArgText,);
      const family = parsed === null ? null : matchFamily(parsed, DYNAMIC_FAMILIES,);
      if (family !== null) {
        results.push({ family: family.prefix, file: relPath, line: i + 1, },);
      } else if (dynamicKeyAllowed) {
        if (!markerHasReason(rawLines, i, file.endsWith(".html",),)) {
          results.push({ reasonless: true, file: relPath, line: i + 1, },);
        }
      } else {
        results.push({ dynamic: firstArgText, file: relPath, line: i + 1, },);
      }
      continue;
    }
    if (
      flagUnquoted &&
      firstArgText.length > 0 &&
      !/^["`\x27]/.test(firstArgText,) &&
      /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(firstArgText,)
    ) {
      if (dynamicKeyAllowed) {
        // The marker exempts the site; a bare marker is still recorded so
        // the reasonless-marker policy can warn about it.
        if (!markerHasReason(rawLines, i, file.endsWith(".html",),)) {
          results.push({ reasonless: true, file: relPath, line: i + 1, },);
        }
      } else {
        results.push({ unquoted: firstArgText, file: relPath, line: i + 1, },);
      }
      continue;
    }
    // Extract all string literals from the first argument span
    const litRe = /(['"])((?:\\.|(?!\1).)*)\1/g;
    let lm;
    while ((lm = litRe.exec(argSpan,)) !== null) {
      if (lm.index >= firstArgLimit) { break; }
      const key = lm[2];
      if (key.includes("${",)) { continue; }
      // Check for + concatenation adjacent to this literal
      const before = argSpan.slice(0, lm.index,).trimEnd();
      const after = argSpan.slice(lm.index + lm[0].length,).trimStart();
      if (before.endsWith("+",) || after.startsWith("+",)) { continue; }
      const found = { file: relative(SRC_DIR, file,), line: i + 1, };
      if (/^[a-zA-Z][\w]*(\.[\w]+)+$/.test(key,)) {
        results.push({ key, ...found, },);
      } else if (isHumanReadable(key,)) {
        results.push({ literal: key, ...found, },);
      } else if (firstArgText === lm[0]) {
        // The entire first argument is one literal that is not a
        // dot-namespaced catalog key, so t() renders it raw.
        results.push({ literal: key, ...found, },);
      }
    }
  }
  return results;
}

async function main() {
  const en = JSON.parse(readFileSync(EN_JSON, "utf-8",),);
  const catalog = new Set(flatten(en,),);

  const files = [
    ...collectFiles(SRC_DIR,),
    ...(existsSync(PACKAGES_DIR,) ? collectFiles(PACKAGES_DIR,) : []),
  ];
  const allKeys = [];
  for (const f of files) {
    const text = readFileSync(f, "utf-8",);
    allKeys.push(...extractKeys(text, f,),);
  }

  const missing = [];
  const literals = [];
  const unquoted = [];
  const dynamics = [];
  const reasonless = [];
  const unterminated = [];
  const familySites = new Set();
  const seen = new Set();
  // seen also carries literal/unquoted/dynamic/reasonless bookkeeping ids,
  // so the success message counts static keys from this dedicated set.
  const staticKeys = new Set();
  for (const entry of allKeys) {
    if (entry.unterminated) {
      const id = `unterminated:${entry.file}:${entry.line}`;
      if (seen.has(id,)) { continue; }
      seen.add(id,);
      unterminated.push(entry,);
      continue;
    }
    if (entry.literal) {
      const id = `literal:${entry.literal}@${entry.file}:${entry.line}`;
      if (seen.has(id,)) { continue; }
      seen.add(id,);
      literals.push(entry,);
      continue;
    }
    if (entry.unquoted) {
      const id = `unquoted:${entry.unquoted}@${entry.file}:${entry.line}`;
      if (seen.has(id,)) { continue; }
      seen.add(id,);
      unquoted.push(entry,);
      continue;
    }
    if (entry.family) {
      familySites.add(entry.family,);
      continue;
    }
    if (entry.reasonless) {
      const id = `reasonless@${entry.file}:${entry.line}`;
      if (seen.has(id,)) { continue; }
      seen.add(id,);
      reasonless.push(entry,);
      continue;
    }

    if (entry.dynamic) {
      const id = `dynamic:${entry.dynamic}@${entry.file}:${entry.line}`;
      if (seen.has(id,)) { continue; }
      seen.add(id,);
      dynamics.push(entry,);
      continue;
    }
    const { key, file, line, } = entry;
    if (seen.has(key,)) { continue; }
    seen.add(key,);
    staticKeys.add(key,);
    if (!catalog.has(key,)) {
      missing.push({ key, file, line, },);
    }
  }

  // Runtime registry check: the palette renders the raw key when a runtime-registered
  // command lacks a catalog key, and the static scan is blind to template-built keys.
  // Skipped when the registry module cannot load (this gate's own test fixtures copy
  // the gate without src/).
  const unkeyed = [];
  try {
    // listAllCommands, not listCommands: availability-gated stubs (/sfx etc.
    // before a provider is configured) stay hidden from the palette but remain
    // callable by direct slash input, so they still need their catalog key.
    const { listAllCommands, } = await import(join(SRC_DIR, "assistant", "commands", "index.ts",));
    for (const name of listAllCommands()) {
      if (!catalog.has(`commands.${name}`,)) {
        unkeyed.push(name,);
      }
    }
  } catch {
    // No registry in this tree — static check only.
  }

  // Dynamic family check: when the scan found template-literal call sites
  // that resolved to a family, every concrete key those families can
  // produce must exist in en.json and (per LOCALE_FAMILY_CHECK) in every
  // other locale catalog.
  const { lines: familyLines, blocking: familyBlocking, } = await familyCheckReport(
    familySites,
    catalog,
    join(PROJECT_ROOT, "src", "public", "locales",),
    flatten,
    readdirSync,
    readFileSync,
  );

  const reasonlessBlocking = REASONLESS_MARKER_MODE === "error" && reasonless.length > 0;
  const clean = missing.length === 0 && unkeyed.length === 0 && literals.length === 0 &&
    unquoted.length === 0 && dynamics.length === 0 && unterminated.length === 0 &&
    !familyBlocking && !reasonlessBlocking;

  if (unterminated.length > 0) {
    console.log(
      `i18n - keys: ${unterminated.length} unterminated t() call(s) (argument does not close within the scan window):`,
    );
    for (const { file, line, } of unterminated.sort((a, b,) => a.file.localeCompare(b.file,) || a.line - b.line)) {
      console.log(`  (${file}:${line})`,);
    }
  }
  for (const line of gateFindingLines({ missing, literals, unquoted, dynamics, },)) {
    console.log(line,);
  }
  for (const line of unkeyedCommandLines(unkeyed,)) {
    console.log(line,);
  }
  for (const line of familyLines) { console.log(line,); }
  for (const line of reasonlessReport(reasonless, REASONLESS_MARKER_MODE,).lines) {
    console.log(line,);
  }
  if (clean) {
    console.log(
      `i18n - keys: all ${staticKeys.size} static t() keys and all dynamic family keys resolve in en.json; no bare or human-readable t() literals; no unquoted t() keys; all runtime commands keyed`,
    );
    return;
  }
  console.log(
    "Add missing keys to en.json, replace literals with catalog keys, then run `bun run i18n:fix` to propagate.",
  );
  process.exit(1,);
}

if (import.meta.main) {
  await main();
}
