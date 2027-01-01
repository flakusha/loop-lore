// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-run configuration for the parallel check runner: project paths, the
 * machine-readable report locations, per-RUN scratch dirs, invocation mode,
 * and the parallelism knobs. Declarations only — no I/O side effects.
 */

// oxlint-disable-next-line import/no-nodejs-modules
import path from "node:path";
import { parseIntOr, } from "../../../src/utils/parse-number.ts";

// ── Run checks in parallel ──────────────────────────────────────

export const PROJECT_ROOT = path.resolve(import.meta.dir, "../../..",),
  // Machine-readable report: written after every run, git-ignored (.tmp/).
  REPORT_DIR_RELATIVE = ".tmp",
  // Canonical (latest-run) report path. Updated atomically on every run;
  // consumers that only care about "the most recent report" read this file.
  REPORT_RELATIVE = ".tmp/check-report.json",
  REPORT_PATH = path.resolve(PROJECT_ROOT, REPORT_DIR_RELATIVE, "check-report.json",),
  // `.latest` symlink always points at the per-run filename written for the
  // most recent run, so external tools that don't know RUN_ID can chase a
  // stable filename. Symlink target is updated atomically via temp + rename.
  REPORT_LATEST_PATH = path.resolve(PROJECT_ROOT, ".tmp/check-report.latest.json",),
  // Per-run retention: how many historical `.tmp/check-report-<RUN_ID>.json`
  // files to keep. Older reports are pruned on each new run. ~200KB per
  // report × 20 = ~4MB worst-case disk footprint per worktree, auto-GC'd.
  REPORT_RETENTION_COUNT = 20,
  // Per-check output cap for the report (guards against multi-MB failure dumps).
  MAX_OUTPUT_CHARS = 100_000,
  // Run identity: unique per invocation; embedded in the report, used as the
  // per-run filename, and used to make the on-disk write atomic. Declared
  // before the per-tool scratch dirs because they embed it in their paths.
  RUN_ID = `${process.pid}-${Date.now().toString(36,)}`,
  // Per-tool scratch dir under .tmp/, keyed by RUN_ID so concurrent or
  // successive runs do not clobber each other's coverage/jscpd output.
  // The paths are exposed as `CHECK_REPORT_COVERAGE_LCOV` /
  // `CHECK_REPORT_JSCPD` for downstream consumers and pruned alongside the
  // check-report retention count to keep disk usage bounded.
  RUN_TMP_DIR_RELATIVE = `.tmp/run-${RUN_ID}`,
  RUN_TMP_DIR = path.resolve(PROJECT_ROOT, RUN_TMP_DIR_RELATIVE,),
  // Sub-paths consumed by `scripts/check/coverage.mjs` and the jscpd ratchet
  // gate (`scripts/check/jscpd-ratchet.mjs`).
  COVERAGE_DIR_RELATIVE = `${RUN_TMP_DIR_RELATIVE}/coverage`,
  COVERAGE_DIR = path.resolve(PROJECT_ROOT, COVERAGE_DIR_RELATIVE,),
  COVERAGE_LCOV = path.resolve(PROJECT_ROOT, COVERAGE_DIR_RELATIVE, "lcov.info",),
  JSCPD_DIR_RELATIVE = `${RUN_TMP_DIR_RELATIVE}/jscpd`,
  JSCPD_DIR = path.resolve(PROJECT_ROOT, JSCPD_DIR_RELATIVE,),
  JSCPD_REPORT_RELATIVE = `${JSCPD_DIR_RELATIVE}/jscpd-report.json`,
  JSCPD_REPORT = path.resolve(PROJECT_ROOT, JSCPD_REPORT_RELATIVE,),
  // Per-run file path. Same JSON content as REPORT_PATH at any given moment.
  PER_RUN_REPORT_PATH = path.resolve(
    PROJECT_ROOT,
    REPORT_DIR_RELATIVE,
    `check-report-${RUN_ID}.json`,
  ),
  // Parallelism for the heavy `bun test` gates: `--parallel=N` hands test
  // FILES to N worker processes (per-file fresh globals; `--isolate` stays
  // for the non-parallel path and is compatible). Without it, isolate runs
  // are strictly sequential on one core — a 7-module scoped diff burned
  // 20-60+ min and made `giwt finalize` unfinishable under any caller
  // timeout (observed SIGTERM kills at 5/10/60 min, exit 143). Cap is
  // deliberately modest: whole heavy gates peak multi-GB RSS and two
  // co-scheduled gates OOM'd this host before; per-file workers are far
  // smaller, but 4-way bounds peak memory on multi-worktree hosts.
  // Override with CHECK_TEST_JOBS=N.
  TEST_JOBS = process.env.CHECK_TEST_JOBS ?? "4",
  // Worker count for the heavy `tests - unit (src)` chunk gate specifically.
  // The unit chunk carries ~97% of the former single mega-gate's test files,
  // so its internal parallelism IS the wall time of the whole test phase:
  // measured on the 32-core dev host, the src suite alone takes ~435s at 4
  // workers and ~200s at 12 (box-wide peak RSS reached ~47GB WITH a second
  // lane's concurrent test runs; tree-isolated estimate ~30GB). Default is
  // measured-safe for a 61GiB host running ONE check; drop it (and
  // CHECK_TEST_POOL below) when finalizing beside two other concurrent runs.
  // Override with CHECK_SRC_TEST_JOBS=N.
  SRC_TEST_JOBS = process.env.CHECK_SRC_TEST_JOBS ?? "12",
  // How many of the test chunk gates (`tests - unit (src)`, `tests - e2e
  // (inproc)`, `tests - plugins`, `tests - scripts (colocated)`) may run
  // CONCURRENTLY in the runner's test pool. They are scheduled after the
  // light pool drains and before the solo tail, so at most TEST_POOL
  // bun-test processes are ever alive at once (each is multi-GB; two FULL
  // suites co-scheduled is the documented OOM shape). The chunk file sets
  // are disjoint, so pool concurrency only overlaps startup/drain of the
  // small chunks around the long unit chunk. Override with CHECK_TEST_POOL=N.
  TEST_POOL = Math.max(1, parseIntOr(process.env.CHECK_TEST_POOL ?? "2", 2,) || 2,);

// Invocation mode — the runner is mode-agnostic; the label only records
// how the check was invoked so fix/ci runs can't masquerade as plain ones.
// check-parallel.mjs parses argv once and applies these before gate modules
// load; importing this module never reads argv.
export let MODE = "plain";
let IS_REPORT_LS = false;

/** Apply the entry point's argv-derived values. */
export function configureConfig({ mode, isReportLs, },) {
  MODE = mode;
  IS_REPORT_LS = isReportLs;
}
