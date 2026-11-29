#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * dprint-drift half of the weave-damage scan (split out of
 * `weave-damage.mjs` under the 250-line size budget): the drift rule's
 * formatter probe and the advisory/damaged classification it feeds.
 */
import { existsSync, } from "node:fs";
import path from "node:path";

const PROJECT_ROOT = path.resolve(import.meta.dir, "..", "..",);

/**
 * `dprint check` over the files the scan already touches. The weave driver
 * resolved one conflict by unioning both sides' import blocks in the WRONG
 * ORDER: typecheck stayed green and only `dprint check` caught it (exit 20).
 *
 * "clean" when the files are formatted (or when there is nothing to check
 * against), "diff" when dprint reports formatting differences, "error" when
 * dprint itself failed.
 */
export function dprintCheck(files, check, root = PROJECT_ROOT,) {
  const output = (proc,) => new TextDecoder().decode(proc.stdout,) + new TextDecoder().decode(proc.stderr,);
  if (files.length === 0) { return { status: "clean", output: "", driftFiles: new Set(), }; }
  // WEAVE_DPRINT_STUB is a TEST-ONLY hook: fixture repos cannot execute the
  // repo's dprint (no plugin config), so a subprocess test drives the drift
  // classification through it. "drift" marks every file, "clean" marks none.
  const stub = process.env.WEAVE_DPRINT_STUB;
  if (stub === "drift" || stub === "clean") {
    // Never act silently in a real run: announce the stub on stderr so an
    // operator who exported it by accident sees why dprint went quiet.
    console.error(
      `weave - damage scan: WEAVE_DPRINT_STUB=${stub} active — dprint check is stubbed`,
    );
    return stub === "drift"
      ? { status: "diff", output: "", driftFiles: new Set(files,), stubbed: true, }
      : { status: "clean", output: "", driftFiles: new Set(), stubbed: true, };
  }
  // No config, no rules: there is nothing for dprint to check against.
  if (!existsSync(path.join(root, "dprint.json",),)) {
    return { status: "clean", output: "", driftFiles: new Set(), };
  }
  const driftFiles = new Set();
  let errorOutput = "";
  // Per-file checks so drift can be attributed to exactly the files the
  // damage rule names (non-empty diff AND drift), and so pre-existing
  // drift in an unchanged file is advisory instead of gating.
  const checkFile = check ?? defaultDprintCheckFile;
  for (const file of files) {
    const probe = checkFile(file,);
    if (probe.exitCode === 20) {
      driftFiles.add(file,);
      continue;
    }
    // 14 = no files matched dprint's config; 0 = clean.
    if (probe.exitCode !== 0 && probe.exitCode !== 14) {
      errorOutput += `dprint check ${file} exited ${probe.exitCode}\n${probe.output}`;
    }
  }
  if (errorOutput.length > 0) {
    return { status: "error", output: errorOutput, driftFiles, };
  }
  return { status: driftFiles.size > 0 ? "diff" : "clean", output: "", driftFiles, };
}

/**
 * The production per-file dprint probe (injectable for in-process tests).
 * Returns dprint's own stdout/stderr next to the exit code so a broken
 * toolchain is diagnosable instead of a bare "exited N".
 */
export function defaultDprintCheckFile(file,) {
  const proc = Bun.spawnSync(["bunx", "dprint", "check", file,], {
    cwd: PROJECT_ROOT,
    stdout: "pipe",
    stderr: "pipe",
  },);
  const output = new TextDecoder().decode(proc.stdout,) +
    new TextDecoder().decode(proc.stderr,);
  return { exitCode: proc.exitCode, output, };
}

/**
 * Whether `file` has a NON-EMPTY `git diff <base> -- <file>`. Weave damage
 * requires a diff: a file whose content matches <base> carries pre-existing
 * drift (repo bookkeeping reformats that predate the weave), which is
 * advisory and must not fail the gate.
 */
export function hasDiffVsBase(base, file, cwd = PROJECT_ROOT,) {
  const proc = Bun.spawnSync(["git", "diff", "--quiet", base, "--", file,], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  },);
  return proc.exitCode !== 0;
}

/**
 * The advisory half of the drift rule: scanned files dprint flags whose
 * content is identical to <base> (non-empty diff required for damage).
 * @param base the weave base ref
 * @param scanned the files the scan touched
 * @param driftFiles files dprint reported drift on
 * @param cwd repo to run the diff in (injectable for fixture tests)
 * @returns the pre-existing-drift subset in scan order
 */
export function advisoryDriftFiles(base, scanned, driftFiles, cwd = PROJECT_ROOT,) {
  return scanned.filter((file,) => driftFiles.has(file,) && !hasDiffVsBase(base, file, cwd,));
}
