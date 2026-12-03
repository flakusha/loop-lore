// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Plan-artifact prelude for the parallel check runner: a fresh worktree has
 * none of the gitignored generated `.plan/` artifacts, so every artifact
 * freshness gate would report a guaranteed miss. Before the sweep, if any
 * selected gate depends on the artifacts, regenerate them once via
 * `bun run plan:artifacts` — presence does not imply freshness after a rebase.
 * The prelude never fails or aborts the run — the dependent gates are
 * advisory by design; generation failure degrades to exactly the
 * pre-prelude behaviour (advisory misses).
 */

// oxlint-disable-next-line import/no-nodejs-modules
import fs from "node:fs";
import { DEFAULT_GATE_TIMEOUT_MS, runGateWithTimeout, } from "../gate-timeout.mjs";
import { PROJECT_ROOT, } from "./config.mjs";

/** The generated artifact paths (relative to `.plan/`) that `bun run plan:artifacts` produces — see .plan/artifact-spec.md. */
export const PLAN_ARTIFACTS = [
  "code-map.json",
  "epics-index.md",
  "feature-matrix.md",
  "interconnect.json",
  "interconnect.md",
  "priority-matrix.md",
  "entry-map.md",
];

/**
 * Gates whose result depends on the generated artifacts existing:
 *
 * - "code-map - freshness": diffs .plan/code-map.json against a fresh rebuild.
 * - "plan - validate": reports the whole set uninitialized when any is missing.
 * - "plan - matrix": diffs .plan/feature-matrix.md against a fresh rebuild.
 * - "plan - priority": diffs .plan/priority-matrix.md against a fresh rebuild.
 * - "plan - entry map": diffs .plan/entry-map.md against a fresh rebuild.
 * - "plan - artifacts": aggregates every artifact regenerate-and-diff check.
 * - "plan - ticket index (sync)": giwt sync reads the interconnect pair and
 *   reports the set uninitialized when they are missing.
 * - "md - lint": resolves markdown links into the generated artifacts
 *   (docs/i18n/README.*.md, .plan/README.md).
 */
export const PLAN_ARTIFACT_DEPENDENT_GATES = new Set([
  "code-map - freshness",
  "plan - validate",
  "plan - matrix",
  "plan - priority",
  "plan - entry map",
  "plan - artifacts",
  "plan - ticket index (sync)",
  "md - lint",
],);

/**
 * Regenerate plan artifacts before the gate sweep when a dependent gate is selected.
 *
 * @param {object} options
 * @param {string} [options.projectRoot] Repo root the sentinels resolve against (defaults to PROJECT_ROOT).
 * @param {Iterable<string>} options.selectedGateNames Gate names this run will execute.
 * @param {(absolutePath: string) => boolean} [options.exists] Sentinel probe (defaults to fs.existsSync).
 * @param {(command: string) => Promise<{exitCode: number|null, output: string}>} [options.run] Generator invocation (defaults to the bounded per-gate runner).
 * @param {(line: string) => void} [options.log] Output sink (defaults to console.log).
 * @returns {Promise<void>} Never throws; generator failure only logs a warning.
 */
export async function ensurePlanArtifacts({
  projectRoot = PROJECT_ROOT,
  selectedGateNames,
  exists = (absolutePath,) => fs.existsSync(absolutePath,),
  run = defaultRun,
  log = console.log,
},) {
  const selected = new Set(selectedGateNames,);
  const needed = [...PLAN_ARTIFACT_DEPENDENT_GATES,].filter((name,) => selected.has(name,));
  if (needed.length === 0) { return; }

  // `exists` proves presence, not freshness: a rebase leaves old generated
  // files in place and the freshness gates then emit stale advisories.
  const missing = PLAN_ARTIFACTS
    .map((relative,) => `${projectRoot}/.plan/${relative}`)
    .filter((absolute,) => !exists(absolute,));

  const startedAt = performance.now();
  let result;
  try {
    result = await run("bun run plan:artifacts",);
  } catch {
    log(
      "plan-artifacts: WARNING — generation failed; plan freshness gates will report missing or stale artifacts",
    );
    return;
  }
  const durationMs = Math.round(performance.now() - startedAt,);
  if (result.exitCode !== 0) {
    log(
      `plan-artifacts: WARNING — generation failed (exit ${result.exitCode}); plan freshness gates will report missing or stale artifacts`,
    );
    const tail = result.output.trimEnd().split("\n",).slice(-10,).join("\n",);
    if (tail.length > 0) {
      log(tail,);
    }
    return;
  }
  log(
    missing.length > 0
      ? `plan-artifacts: generated ${missing.length} missing artifact(s) via bun run plan:artifacts (${durationMs} ms)`
      : `plan-artifacts: refreshed artifacts via bun run plan:artifacts (${durationMs} ms)`,
  );
}

/**
 * Spawn the generator under bash with the default per-gate deadline so a
 * wedged generation cannot hang the runner.
 *
 * @param {string} command Shell command string.
 * @returns {Promise<{exitCode: number|null, output: string}>}
 * @throws {Error} If the child process cannot be spawned at all.
 */
async function defaultRun(command,) {
  const result = await runGateWithTimeout({
    name: "plan-artifacts",
    command,
    timeoutMs: DEFAULT_GATE_TIMEOUT_MS,
    cwd: PROJECT_ROOT,
  },);
  return { exitCode: result.exitCode, output: `${result.stdout}${result.stderr}`, };
}
