// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Standalone secrets-in-patch scanner CLI (TASK-recursive-self-improvement-
 * secrets-in-patch-pre-commit-scanner).
 *
 *   bun run scripts/secret-scan.ts <patch-file>... [--allowlist <path-substring>...]
 *   git diff | bun run scripts/secret-scan.ts
 *
 * Scans unified diffs for credential material (AWS keys, GitHub tokens, PEM
 * blocks, `.credentials.env` paths, high-entropy assignments) via
 * `src/agent/api/secret-scan.ts` and exits 1 when any hit is found, printing
 * `file:line kind` per finding. Allowlist entries are path substrings for test
 * fixtures (explicit paths only, never pattern negation).
 * @module scripts/secret-scan
 */
import fs from "node:fs";
import { scanPatchForSecrets, type SecretHit, } from "../src/agent/api/secret-scan";
import { argument, multiple, object, option, optional, runScript, string, } from "../src/cli/parser";

/** Parsed CLI surface. */
export interface SecretScanArgs {
  readonly patches: readonly string[];
  readonly allowlist: readonly string[];
}

/** Injectable I/O seams so the CLI is testable without a real filesystem. */
export interface SecretScanIo {
  /** Read a patch file; throws on missing/unreadable paths. */
  readonly readFile: (path: string,) => string;
  /** Read standard input when no patch files are given. */
  readonly readStdin: () => string;
  /** Line sink for scan results. */
  readonly log: (line: string,) => void;
}

/** Render one hit as `file:line kind`. */
export function formatHit(hit: SecretHit,): string {
  return `${hit.file}:${String(hit.line,)} ${hit.kind}`;
}

/**
 * Assemble the patch text: concatenation of the named files, or stdin when
 * no files are given.
 * @throws When a named patch file cannot be read.
 */
export function readPatches(paths: readonly string[], io: SecretScanIo,): string {
  if (paths.length === 0) {
    return io.readStdin();
  }
  return paths.map((path,) => io.readFile(path,)).join("\n",);
}

/**
 * Scan and report; returns the process exit code (1 on any hit).
 * @throws When a patch file cannot be read (propagated from {@link readPatches}).
 */
export function scanAndReport(
  args: SecretScanArgs,
  io: SecretScanIo,
): number {
  const diff = readPatches(args.patches, io,);
  const hits = scanPatchForSecrets(diff, { allowlist: args.allowlist, },);
  for (const hit of hits) {
    io.log(formatHit(hit,),);
  }
  io.log(
    hits.length === 0
      ? "no secrets found"
      : `${String(hits.length,)} secret hit(s) - commit rejected`,
  );
  return hits.length === 0 ? 0 : 1;
}

const parser = object({
  patches: multiple(argument(string({ metavar: "PATCH_FILE", },),),),
  allowlist: multiple(option("--allowlist", string(),),),
},);

/** Parse argv into {@link SecretScanArgs}. */
export function parseArgs(argv: readonly string[],): SecretScanArgs {
  const parsed = runScript(parser, {
    programName: "secret-scan",
    brief: "Scan unified diffs for credential material before commit.",
    description: "Reads patch files (or stdin) and exits 1 when AWS keys, GitHub " +
      "tokens, PEM blocks, .credentials.env paths or high-entropy " +
      "assignments appear on added lines.",
    examples: "git diff | bun run scripts/secret-scan.ts",
    args: argv,
  },);
  return { patches: parsed.patches, allowlist: parsed.allowlist, };
}

const cliIo: SecretScanIo = {
  readFile: (path,) => fs.readFileSync(path, "utf8",),
  readStdin: () => fs.readFileSync(0, "utf8",),
  log: (line,) => console.log(line,),
};

if (import.meta.main) {
  process.exit(scanAndReport(parseArgs(process.argv.slice(2,),), cliIo,),);
}
