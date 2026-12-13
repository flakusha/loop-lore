// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 340

// Opt-in vendor sync: `bun scripts/vendor.ts sync [--name <name>] [--dry-run] [--json] [--backend <...>]`.
// vendor/ is gitignored scratch; sync converges [vendor.<name>] pins, prunes
// top-level dirs, then applies patches in order. Reverse --check skips an
// applied stack; wrong HEAD, non-git dir or unexplained tracked dirt refuses.
// --dry-run validates with no network/mutation, non-zero unless settled.

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, } from "node:fs";
import { join, } from "node:path";
import {
  argument,
  choice,
  flag,
  object,
  option,
  optional,
  runScript,
  string,
  withDefault,
} from "../src/cli/parser";
import {
  BUILT_BACKENDS,
  type BuiltBackend,
  type BuiltSelector,
  defaultBuiltIO,
  ensureBuilt,
  parseBuilt,
  resetHint,
  selectBuilt,
  type VendorBuilt,
  type VendorBuiltIO,
} from "./vendor-built.js";

export type {
  BuiltArchive,
  BuiltBackend,
  BuiltSelector,
  VendorBuilt,
  VendorBuiltIO,
} from "./vendor-built.js";

const LF = ["-c", "core.autocrlf=false", "-c", "core.eol=lf",];
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SHA = /^[0-9a-f]{40}$/;

export interface VendorSource {
  name: string;
  url: string;
  rev: string;
  patches: string[];
  prune: string[];
  built?: VendorBuilt;
}

export type SourceStatus = "converged" | "needs-sync" | "refused";
export interface SourceResult {
  name: string;
  status: SourceStatus;
  detail: string;
  /** Repo-relative installed binary path for built sources. */
  binaryPath?: string;
}
export interface SyncReport {
  sources: SourceResult[];
}

function segment(value: unknown, field: string,): string {
  if (typeof value !== "string" || !SEGMENT.test(value,) || value.includes("..",)) {
    throw new Error(`invalid ${field}: ${JSON.stringify(value,)} (top-level name, no separators or "..")`,);
  }
  return value;
}

function segments(value: unknown, field: string,): string[] {
  if (value === undefined) { return []; }
  if (!Array.isArray(value,)) { throw new Error(`invalid ${field}: expected an array`,); }
  return value.map((item,) => segment(item, field,));
}

/** Parse and strictly validate the manifest.
 * @throws On any invalid field. */
export function parseManifest(
  text: string,
  selector: BuiltSelector | null = { platform: process.platform, arch: process.arch, },
): VendorSource[] {
  const parsed = Bun.TOML.parse(text,) as { vendor?: Record<string, unknown> };
  const table = parsed?.vendor;
  if (table === null || typeof table !== "object" || Array.isArray(table,)) {
    throw new Error("invalid vendor: expected [vendor.<name>] tables",);
  }
  return Object.entries(table,).map(([name, raw,],) => {
    const source = segment(name, `vendor.${name} name`,);
    if (raw === null || typeof raw !== "object" || Array.isArray(raw,)) {
      throw new Error(`invalid vendor.${source}: expected a table`,);
    }
    const entry = raw as Record<string, unknown>;
    if (typeof entry.url !== "string" || !/^https:\/\/\S+$/.test(entry.url,)) {
      throw new Error(`invalid vendor.${source}.url: ${JSON.stringify(entry.url,)} (expected an HTTPS URL)`,);
    }
    if (typeof entry.rev !== "string" || !SHA.test(entry.rev,)) {
      throw new Error(`invalid vendor.${source}.rev: ${JSON.stringify(entry.rev,)} (expected 40 hex chars)`,);
    }
    const pins = entry.built === undefined ? undefined : parseBuilt(entry.built, source,);
    const built = pins === undefined || selector === null ? undefined : selectBuilt(pins, source, selector,);
    return {
      name: source,
      url: entry.url,
      rev: entry.rev,
      patches: segments(entry.patches, `vendor.${source}.patches`,),
      prune: segments(entry.prune, `vendor.${source}.prune`,),
      built,
    };
  },);
}

function patchPath(root: string, source: VendorSource, patch: string,): string {
  return join(root, "vendor_patches", source.name, patch,);
}

/** Refuse before any mutation when a declared patch file is absent.
 * @throws On a missing patch file. */
export function validatePatchFiles(root: string, sources: VendorSource[],): void {
  for (const source of sources) {
    for (const patch of source.patches) {
      if (!existsSync(patchPath(root, source, patch,),)) {
        throw new Error(`vendor ${source.name}: missing patch file vendor_patches/${source.name}/${patch}`,);
      }
    }
  }
}

interface GitResult {
  code: number;
  out: string;
  err: string;
}

function git(cwd: string, args: string[], stdin?: Buffer,): GitResult {
  const proc = Bun.spawnSync(["git", ...LF, ...args,], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    ...(stdin === undefined ? {} : { stdin, }),
  },);
  return {
    code: proc.exitCode ?? 1,
    out: proc.stdout.toString().trim(),
    err: proc.stderr.toString().trim(),
  };
}

function refused(name: string, detail: string,): SourceResult {
  return { name, status: "refused", detail, };
}
function converged(name: string, detail: string,): SourceResult {
  return { name, status: "converged", detail, };
}

// LF-normalize patch context on stdin: a CRLF patch must match the LF tree.
function applyPatch(root: string, source: VendorSource, dir: string, patch: string, flags: string[],): GitResult {
  const bytes = readFileSync(patchPath(root, source, patch,),);
  const lf = bytes.includes(0x0d,)
    ? Buffer.from(bytes.toString("binary",).replace(/\r\n/g, "\n",), "binary",)
    : bytes;
  return git(dir, ["apply", ...flags, "-",], lf,);
}

// Paths from LF-normalized ---/+++ headers; /dev/null has no a/ or b/ side.
function patchPaths(root: string, source: VendorSource,): Set<string> {
  const paths = new Set<string>();
  for (const patch of source.patches) {
    const text = readFileSync(patchPath(root, source, patch,), "utf8",).replace(/\r\n/g, "\n",);
    for (const line of text.split("\n",)) {
      const match = /^(?:\+\+\+|---) [ab]\/(.+)$/.exec(line.trimEnd(),);
      if (match) { paths.add(match[1]!.split("\t",)[0]!,); }
    }
  }
  return paths;
}

function changedPaths(dir: string,): string[] {
  const out = [git(dir, ["diff", "--name-only",],).out, git(dir, ["diff", "--cached", "--name-only",],).out,].join(
    "\n",
  );
  return [...new Set(out.split("\n",).map((line,) => line.trim()).filter(Boolean,),),];
}

function allApplied(root: string, source: VendorSource, dir: string,): boolean {
  return source.patches.length > 0 &&
    source.patches.every((patch,) => applyPatch(root, source, dir, patch, ["--reverse", "--check",],).code === 0);
}

function applyPatches(root: string, source: VendorSource, dir: string,): SourceResult {
  let applied = 0;
  let skipped = 0;
  for (const patch of source.patches) {
    if (applyPatch(root, source, dir, patch, ["--reverse", "--check",],).code === 0) {
      skipped++;
      continue;
    }
    const check = applyPatch(root, source, dir, patch, ["--check",],);
    if (check.code !== 0) { return refused(source.name, `patch ${patch} failed: ${check.err || check.out}`,); }
    const result = applyPatch(root, source, dir, patch, [],);
    if (result.code !== 0) { return refused(source.name, `patch ${patch} failed: ${result.err || result.out}`,); }
    applied++;
  }
  const detail = source.patches.length === 0 ? "clean at pin" : `applied ${applied}, already applied ${skipped}`;
  return converged(source.name, detail,);
}

function cloneSource(source: VendorSource, dir: string,): SourceResult | null {
  mkdirSync(dir, { recursive: true, },);
  const steps = [
    ["init", "-q",],
    ["remote", "add", "origin", source.url,],
    ["fetch", "--depth", "1", "origin", source.rev,],
    ["checkout", "--detach", "FETCH_HEAD",],
  ];
  for (const args of steps) {
    const result = git(dir, args,);
    if (result.code !== 0) { return refused(source.name, `${args[0]} failed: ${result.err || result.out}`,); }
  }
  return null;
}

function prune(dir: string, names: string[],): void {
  for (const name of names) { rmSync(join(dir, name,), { recursive: true, force: true, maxRetries: 3, },); }
}

function ensureSource(root: string, source: VendorSource, dryRun: boolean,): SourceResult {
  const dir = join(root, "vendor", source.name,);
  if (!existsSync(dir,)) {
    if (dryRun) {
      return { name: source.name, status: "needs-sync", detail: `would clone ${source.url} at ${source.rev}`, };
    }
    const failure = cloneSource(source, dir,);
    if (failure) { return failure; }
    prune(dir, source.prune,);
    return applyPatches(root, source, dir,);
  }
  if (!statSync(dir,).isDirectory() || !existsSync(join(dir, ".git",),)) {
    return refused(
      source.name,
      `vendor/${source.name} is not a git checkout; ${resetHint(source.name,)} then sync`,
    );
  }
  const head = git(dir, ["rev-parse", "HEAD",],);
  if (head.code !== 0 || head.out !== source.rev) {
    return refused(
      source.name,
      `HEAD ${head.out || "?"} != pin ${source.rev}; ${resetHint(source.name,)} then sync`,
    );
  }
  const changed = changedPaths(dir,);
  const allowed = patchPaths(root, source,);
  const unexpected = changed.filter((path,) => !allowed.has(path,));
  if (unexpected.length > 0) {
    return refused(
      source.name,
      `dirty tracked worktree in vendor/${source.name}: ${unexpected.join(", ",)}; user edits kept, ${
        resetHint(source.name,)
      } to reset`,
    );
  }
  const applied = allApplied(root, source, dir,);
  if (changed.length > 0 && !applied) {
    return refused(
      source.name,
      `dirty tracked worktree in vendor/${source.name}: changes do not match the patch stack; user edits kept, ${
        resetHint(source.name,)
      } to reset`,
    );
  }
  if (applied) { return converged(source.name, "patches already applied",); }
  if (source.patches.length === 0) { return converged(source.name, "clean at pin",); }
  if (dryRun) {
    return { name: source.name, status: "needs-sync", detail: `would apply ${source.patches.length} patch(es)`, };
  }
  prune(dir, source.prune,);
  return applyPatches(root, source, dir,);
}

/** Narrow to one named component; unknown names refuse before any sync.
 * @throws On an unknown component name. */
export function selectSources(sources: VendorSource[], name?: string,): VendorSource[] {
  if (name === undefined) { return sources; }
  const found = sources.filter((source,) => source.name === name);
  if (found.length === 0) {
    throw new Error(`unknown vendor ${JSON.stringify(name,)} (available: ${sources.map((s,) => s.name).join(", ",)})`,);
  }
  return found;
}

/** Converge every declared source; no network or mutation under dryRun.
 * @throws On invalid manifest input or a missing patch file. */
export function syncSources(
  root: string,
  sources: VendorSource[],
  dryRun = false,
  io: VendorBuiltIO = defaultBuiltIO,
): SyncReport {
  validatePatchFiles(root, sources.filter((source,) => source.built === undefined),);
  return {
    sources: sources.map((source,) =>
      source.built === undefined
        ? ensureSource(root, source, dryRun,)
        : ensureBuilt(root, source, dryRun, io,)
    ),
  };
}

const parser = object({
  command: argument(choice(["sync",],),),
  dryRun: withDefault(flag("--dry-run",), false,),
  json: withDefault(flag("--json",), false,),
  backend: optional(option("--backend", choice(BUILT_BACKENDS,),),),
  name: optional(option("--name", string(),),),
},);

function parseArgs(argv: readonly string[],) {
  // Optique reports parse errors on stderr; keep the --json error channel on stdout.
  if (argv.includes("--json",)) {
    const exit = process.exit.bind(process,);
    process.exit = (code?: number,) => {
      if (code === 2) {
        process.stdout.write(`${JSON.stringify({ error: "invalid arguments", },)}\n`,);
      }
      return exit(code,);
    };
  }
  return runScript(parser, {
    programName: "vendor",
    brief: "Converge pinned vendor sources (opt-in).",
    description: "Syncs vendor/ from vendor.manifest.toml; --dry-run validates without network or mutation.",
    examples: "bun scripts/vendor.ts sync [--name <name>] [--dry-run] [--json] [--backend cpu|vulkan|cuda|metal]",
    errorExitCode: 2,
    help: "option",
    args: argv,
  },);
}

// Importing this module for its pure helpers must not run the CLI.
if (import.meta.main) {
  const { dryRun, json, backend, name, } = parseArgs(process.argv.slice(2,),);
  try {
    const root = join(import.meta.dir, "..",);
    const selector: BuiltSelector | undefined = backend === undefined
      ? undefined
      : { platform: process.platform, arch: process.arch, backend, };
    const sources = parseManifest(readFileSync(join(root, "vendor.manifest.toml",), "utf8",), selector,);
    const report = syncSources(root, selectSources(sources, name,), dryRun,);
    const ok = report.sources.every((source,) => source.status === "converged");
    if (json) {
      process.stdout.write(`${JSON.stringify({ data: report, },)}\n`,);
    } else {
      for (const source of report.sources) {
        const prefix = source.status === "refused" ? "ERROR" : source.status.toUpperCase();
        const path = source.binaryPath === undefined ? "" : ` (binaryPath ${source.binaryPath})`;
        process.stdout.write(`${prefix} ${source.name}: ${source.detail}${path}\n`,);
      }
    }
    process.exit(ok ? 0 : 1,);
  } catch (error) {
    const text = `vendor: ERROR: ${error instanceof Error ? error.message : String(error,)}`;
    if (json) { process.stdout.write(`${JSON.stringify({ error: text, },)}\n`,); }
    else { process.stderr.write(`${text}\n`,); }
    process.exit(1,);
  }
}
