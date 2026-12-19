// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Changelog gate.
 *
 * Enforces Keep-a-Changelog structure on `CHANGELOG.md` (single source of
 * truth for release notes — GitHub release notes are derived from it, never
 * re-parsed from `git log`).
 *
 * Checks:
 *  1. `## [Unreleased]` section exists.
 *  2. Every released section matches `## [x.y.z] - YYYY-MM-DD`, with an
 *     optional `-rc.N` suffix for staged (`stg`) release candidates.
 *  3. Sections are newest-first (descending semver, `[Unreleased]` on top).
 *  4. No duplicate version sections.
 *  5. No duplicate `### ` subheadings within `[Unreleased]` (a verbatim
 *     re-paste of a block defeats the weave merge driver's heading-entity
 *     matching and fans out into phantom CHANGELOG conflicts).
 *  6. No verbatim-duplicate bullet inside one `### ` block of `[Unreleased]`
 *     (a merge that re-pastes a bullet leaves the same text twice; the same
 *     text under a different version section is legitimate release history).
 *  7. If the latest `x.y.z` git tag (bare, no `v` prefix — stable or
 *     `-rc.N` candidate) exists, CHANGELOG must already contain a matching
 *     section (prevents releasing with a stale changelog).
 *
 * Usage:
 *   bun run scripts/check-changelog.ts
 *   bun run scripts/check-changelog.ts --ignore-tag   # skip the tag check
 */

import { execSync, } from "node:child_process";
import { readFileSync, } from "node:fs";
import { resolve, } from "node:path";
import { flag, object, runScript, withDefault, } from "../src/cli/parser";

const PROJECT_ROOT = resolve(import.meta.dir, "..",);
const CHANGELOG_PATH = resolve(PROJECT_ROOT, "CHANGELOG.md",);

export interface Section {
  version: string | null; // null for [Unreleased]
  date: string | null;
  line: number;
}

// Release-candidate suffix for staged (`stg`) prereleases: `0.1.0-rc.1`.
// Bare `x.y.z` stays the stable format; `-rc.N` marks a candidate that must
// never be mistaken for the release itself.
const VERSION_RE = /^## \[(\d+\.\d+\.\d+(?:-rc\.\d+)?)\]\s+-\s+(\d{4}-\d{2}-\d{2})$/;
const UNRELEASED_RE = /^## \[Unreleased\]$/;
const SUBHEADING_RE = /^### (.+)$/;

function checkUnreleasedSubheadings(lines: string[],): string[] {
  const errors: string[] = [];
  const start = lines.findIndex((l,) => UNRELEASED_RE.test(l,));
  if (start === -1) { return errors; }
  const rest = lines.slice(start + 1,);
  const end = rest.findIndex((l,) => l.startsWith("## ",));
  const scope = end === -1 ? rest : rest.slice(0, end,);
  const base = start + 2; // 1-based line number of scope[0]
  const seen = new Map<string, number>();
  scope.forEach((line, index,) => {
    const match = SUBHEADING_RE.exec(line,);
    if (!match) { return; }
    const name = match[1]!;
    const prev = seen.get(name,);
    if (prev !== undefined) {
      errors.push(
        `duplicate ### ${name} in [Unreleased] (lines ${prev} and ${base + index})`,
      );
      return;
    }
    seen.set(name, base + index,);
  },);
  return errors;
}

// A top-level bullet line: a list marker in column 0, then the text. An
// indented line is a nested bullet of its parent, not a sibling bullet, so it
// is never compared.
const BULLET_RE = /^[-*+]\s+\S/;
// A fenced code block opener/closer. Lines inside a fence are sample content,
// not release notes, so they are never compared.
const FENCE_RE = /^```/;

// Duplicate bullets inside ONE `### ` block of the Unreleased section. A merge
// that pastes the same bullet twice leaves two identical lines in one block;
// the same text in another version section is legitimate release history and
// is never reported. Comparison is case-sensitive on the raw trimmed line.
function checkUnreleasedDuplicateBullets(lines: string[],): string[] {
  const errors: string[] = [];
  const start = lines.findIndex((l,) => UNRELEASED_RE.test(l,));
  if (start === -1) { return errors; }
  const rest = lines.slice(start + 1,);
  const end = rest.findIndex((l,) => l.startsWith("## ",));
  const scope = end === -1 ? rest : rest.slice(0, end,);
  const base = start + 2; // 1-based line number of scope[0]
  const seen = new Map<string, Map<string, number>>(); // block -> text -> line
  let block = "(no subheading)";
  let inFence = false;
  scope.forEach((line, index,) => {
    if (FENCE_RE.test(line,)) {
      inFence = !inFence;
      return;
    }
    if (inFence) { return; }
    const sub = SUBHEADING_RE.exec(line,);
    if (sub) {
      block = sub[1]!;
      return;
    }
    if (!BULLET_RE.test(line,)) { return; }
    const text = line.trim();
    let blockSeen = seen.get(block,);
    if (!blockSeen) {
      blockSeen = new Map<string, number>();
      seen.set(block, blockSeen,);
    }
    const prev = blockSeen.get(text,);
    if (prev !== undefined) {
      errors.push(
        `duplicate bullet in [Unreleased] ### ${block} (lines ${prev} and ${base + index}): ${text.slice(0, 80,)}`,
      );
      return;
    }
    blockSeen.set(text, base + index,);
  },);
  return errors;
}

export function parseSections(lines: string[],): { sections: Section[]; errors: string[] } {
  const sections: Section[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();

  lines.forEach((line, index,) => {
    const unreleased = UNRELEASED_RE.exec(line,);
    if (unreleased) {
      sections.push({ version: null, date: null, line: index + 1, },);
      return;
    }
    const match = VERSION_RE.exec(line,);
    if (!match) { return; }
    const version = match[1]!;
    if (seen.has(version,)) {
      errors.push(`duplicate version section [${version}] (line ${index + 1})`,);
      return;
    }
    seen.add(version,);
    sections.push({ version, date: match[2], line: index + 1, },);
  },);

  return { sections, errors, };
}

/** Newest-first ordering over `x.y.z` with optional `-rc.N`: a stable
 * release sorts above its own candidates; candidates order by N. */
export function compareVersions(a: string, b: string,): number {
  const split = (v: string,): { base: number[]; rc: number | null } => {
    const dash = v.indexOf("-",);
    const base = (dash === -1 ? v : v.slice(0, dash,)).split(".",).map(Number,);
    const rc = dash === -1 ? null : Number(v.slice(dash + "-rc.".length,),);
    return { base, rc: rc === null || Number.isNaN(rc,) ? null : rc, };
  };
  const pa = split(a,);
  const pb = split(b,);
  for (let i = 0; i < 3; i++) {
    const diff = (pa.base[i] ?? 0) - (pb.base[i] ?? 0);
    if (diff !== 0) { return diff; }
  }
  if (pa.rc === null && pb.rc === null) { return 0; }
  if (pa.rc === null) { return 1; }
  if (pb.rc === null) { return -1; }
  return pa.rc - pb.rc;
}

function checkOrdering(sections: Section[],): string[] {
  const errors: string[] = [];
  const released = sections.filter((s,) => s.version !== null);
  for (let i = 1; i < released.length; i++) {
    const prev = released[i - 1]!;
    const curr = released[i]!;
    if (compareVersions(prev.version!, curr.version!,) <= 0) {
      errors.push(
        `sections out of order: [${prev.version}] (line ${prev.line}) must be newer than [${curr.version}] (line ${curr.line})`,
      );
    }
  }
  return errors;
}

function latestGitTag(): string | null {
  try {
    // Bare `x.y.z` tags (no `v` prefix), stable or `-rc.N`; `dev-*` and
    // `stg-*` names never match. `sort -V` picks the newest deterministically
    // (an `-rc.N` of the same base may sort above its stable — harmless,
    // the section check applies to whichever tag is newest).
    const tag = execSync(
      `git tag --list '[0-9]*' | sort -V | tail -1`,
      { encoding: "utf-8", cwd: PROJECT_ROOT, },
    ).trim();
    return tag === "" ? null : tag;
  } catch {
    return null;
  }
}

function main(): void {
  const { ignoreTag, } = runScript(
    object({ ignoreTag: withDefault(flag("--ignore-tag",), false,), },),
    {
      programName: "check-changelog",
      brief: "Validate CHANGELOG.md structure and latest-tag coverage.",
      help: "option",
    },
  );
  let content: string;
  try {
    content = readFileSync(CHANGELOG_PATH, "utf-8",);
  } catch {
    console.error("changelog - gate: FAIL - CHANGELOG.md not found",);
    process.exit(1,);
  }

  const lines = content.split("\n",);
  const { sections, errors, } = parseSections(lines,);

  const unreleased = sections.find((s,) => s.version === null);
  if (!unreleased) {
    errors.push("missing `## [Unreleased]` section (Keep a Changelog)",);
  }

  errors.push(...checkOrdering(sections,),);
  errors.push(...checkUnreleasedSubheadings(lines,),);
  errors.push(...checkUnreleasedDuplicateBullets(lines,),);

  const latestTag = ignoreTag ? null : latestGitTag();
  if (latestTag) {
    // Bare tags: no prefix to strip
    const hasSection = sections.some((s,) => s.version === latestTag);
    if (!hasSection) {
      errors.push(
        `latest tag ${latestTag} has no CHANGELOG section - update CHANGELOG.md before tagging`,
      );
    }
  }

  if (errors.length > 0) {
    console.error(`changelog - gate: FAIL (${errors.length})`,);
    for (const err of errors) { console.error(`  - ${err}`,); }
    process.exit(1,);
  }

  const versionCount = sections.filter((s,) => s.version !== null).length;
  console.log(`changelog - gate: OK - [Unreleased] present, ${versionCount} version section(s)`,);
}

if (import.meta.main) {
  main();
}

export { checkUnreleasedDuplicateBullets, checkUnreleasedSubheadings, };
