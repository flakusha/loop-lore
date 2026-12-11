#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Parallel check runner for loop-lore
 * Runs independent checks in parallel and aggregates results
 *
 * Usage:
 *   bun run scripts/check-parallel.mjs [--fix] [--ci] [--report-ls] [--jobs N]
 *   bun run scripts/check-parallel.mjs [--diff-base <ref>] [--gates <csv>] [--skip-gates <csv>]
 *   CHECK_DEFAULT_SKIP_GATES=<csv> default skip only with no CLI gate flag
 *
 * Concurrency cap (added to keep peak RSS sane across multiple worktrees):
 *   --jobs N    Override per-run concurrency cap (default: CHECK_JOBS env, or 4).
 *   CHECK_JOBS  Env override for the same value. The cap controls how many
 *               checks run in parallel; the script still launches all checks,
 *               but processes them in chunks of `jobs` at a time. The default
 *               of 4 bounds the LIGHT pool only — every heavy gate is awaited
 *               one-at-a-time regardless of this value, so it can never start
 *               two bun-test processes. Measured during a real finalize at
 *               JOBS=1: peak 11.93 GB total / 2.79 GB single process on 52.3
 *               GiB available. Raise it with --jobs N / CHECK_JOBS=N when you
 *               know the box has the headroom to spare; drop it to 1 when a
 *               finalize would run beside two other finalizations.
 *
 * Per-gate timeout (every gate is bounded; the child is killed on expiry):
 *   Default   15 min -- DEFAULT_GATE_TIMEOUT_MS in scripts/check/gate-timeout.mjs.
 *   Per gate  GATE_TIMEOUT_MS below names the gates that need a longer budget;
 *             every other gate gets the default.
 *   Env       CHECK_GATE_TIMEOUT_MS=<ms> raises the default (slow hosts, loaded
 *             CI runners) with no code change. An explicit per-gate budget wins
 *             over the env value.
 *   On expiry the gate's whole process group gets SIGTERM, then SIGKILL after a
 *             5s grace, so workers the gate forked die with it. The gate is
 *             reported FAILED with a message naming the gate and its budget in
 *             ms, appended to the output so report clipping cannot drop it, and
 *             the report entry carries `timedOut: true`.
 *
 * Writes a machine-readable report to .tmp/check-report.json after every run
 * (success: summary only; failure: summary + full failed-check output).
 * The report path is logged to stdout.
 *
 * The report is written atomically (temp file + rename) and carries provenance
 * (branch, head commit, worktree, run id, mode), so concurrent runs across
 * many worktrees never produce torn or ambiguous artifacts.
 *
 * --report-ls: no checks run; aggregates the latest report of every git
 * worktree and flags reports stale w.r.t. that worktree's current HEAD.
 */

// ── Imports ─────────────────────────────────────────────────────

// The entry owns argv: runScript parses every flag once, then the parsed
// values are applied to config/context/runner before any gate module loads
// (gates.mjs bakes the filtered table and diff-scoped commands at init).
// Importing this file never parses argv or loads the gate table.
import { flag, object, option, optional, runScript, string, withDefault, } from "../src/cli/parser";
import { configureConfig, } from "./check/parallel/config.mjs";
import { configureContext, FEATURE_PROFILES, } from "./check/parallel/context.mjs";
import { parseGateFlags, } from "./check/parallel/gate-flags.mjs";

// Populated after parsing, before main() runs.
let checks,
  ensureGpgWarm,
  gpgPrecheck,
  runNonBlockingChecks,
  ensurePlanArtifacts,
  cmdReportLs,
  buildReport,
  reportResults,
  writeReport,
  runAllChecks,
  configureRunner;

const parser = object({
  ci: withDefault(flag("--ci",), false,),
  fix: withDefault(flag("--fix",), false,),
  reportLs: withDefault(flag("--report-ls",), false,),
  diffBase: optional(option("--diff-base", string(),),),
  gates: optional(option("--gates", string(),),),
  skipGates: optional(option("--skip-gates", string(),),),
  profile: optional(option("--profile", string(),),),
  jobs: optional(option("--jobs", string(),),),
},);

// Optique reads the next token as an option's value even when it is another
// flag, so `--jobs --report-ls` would swallow --report-ls and start the whole
// sweep. Render a missing/flag-looking value as `--flag=`; the empty value
// still registers the option, while parseGateFlags/profile validation keep
// deciding what the value means. `--jobs` has no empty form, so drop the bare
// flag and leave the following option for Optique to consume.
const VALUE_FLAGS = ["--diff-base", "--gates", "--skip-gates", "--profile", "--jobs",];
function normalizeArgv(argv,) {
  const normalized = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (VALUE_FLAGS.includes(arg,) && (i + 1 >= argv.length || argv[i + 1].startsWith("--",))) {
      if (arg !== "--jobs") {
        normalized.push(`${arg}=`,);
      }
      continue;
    }
    normalized.push(arg,);
  }
  return normalized;
}

// ── Main ────────────────────────────────────────────────────────

async function main(args,) {
  if (args.reportLs) {
    cmdReportLs();
    return;
  }

  // GPG pre-flight: verify the agent cache is warm via a silent trial
  // sign, warm it via the passphrase source or terminal pinentry if cold,
  // or refuse to start. This must run before any check subprocess so a
  // downstream `git commit` against a cold cache never hangs on a
  // pinentry prompt the harness can't answer.
  await ensureGpgWarm();

  // Plan-artifact prelude: a fresh worktree has none of the gitignored
  // generated .plan/ artifacts, so the advisory freshness gates would report
  // a guaranteed miss. If any selected gate reads them, generate them once
  // before the sweep. Never fails the run (see plan-artifacts.mjs).
  await ensurePlanArtifacts({
    selectedGateNames: Object.keys(checks,),
  },);

  // The free-space advisory (pushed inside runAllChecks, right after the
  // cargo target dir is resolved) and the post-sweep notes share one channel.
  const nonBlocking = [];
  const results = await runAllChecks(nonBlocking,);
  const failed = reportResults(results,);

  await runNonBlockingChecks(nonBlocking,);

  writeReport(buildReport({
    exitCode: failed > 0 ? 1 : 0,
    checks: results,
    nonBlocking,
    gpgPrecheck: gpgPrecheck.state,
  },),);

  if (failed > 0) {
    console.log(`\n=== ${failed} check(s) failed ===`,);
    process.exit(1,);
  }

  // `failed` excludes advisory gates by design (see ADVISORY_GATES in
  // check/parallel/gates.mjs), so a run with a red advisory gate reaches here
  // with failed === 0. Printing "All checks passed" then is the blind spot: an
  // auditor skims the terminal line and concludes the suite is green. Exit code
  // is deliberately unchanged — advisory gates must not fail the run.
  const advisoryFailed = results.filter((r,) => r.advisory && !r.passed && !r.skipped).length;
  if (advisoryFailed > 0) {
    console.log(
      `\n=== All blocking checks passed, but ${advisoryFailed} ADVISORY gate(s) failed ===`,
    );
    console.log("!!! This run is NOT green. See the ADVISORY entries above.",);
  } else {
    console.log("\n=== All checks passed ===",);
  }
}

// CLI guard: parsing and gate-module loading happen only when this file is
// executed directly, so an import (tests, tooling) has no argv side effects.
if (import.meta.main) {
  (async () => {
    const args = runScript(parser, {
      programName: "check",
      brief: "Run loop-lore's checks in parallel; gate flags are parsed once here.",
      help: "option",
      errorExitCode: 2,
      args: normalizeArgv(process.argv.slice(2,),),
    },);

    const fail = (msg,) => {
      console.error(msg,);
      process.exit(2,);
    };
    const profileFail = (detail,) => {
      console.error(`error: ${detail}`,);
      console.error(`valid profiles: ${FEATURE_PROFILES.join(", ",)}`,);
      process.exit(2,);
    };

    // parseGateFlags keeps --gates/--skip-gates/CHECK_DEFAULT_SKIP_GATES
    // semantics in one pure helper; the entry owns argv and feeds it in.
    const gateFlags = parseGateFlags(process.argv, process.env, fail,);

    let profile = "full";
    if (args.profile !== undefined) {
      if (gateFlags.gates) {
        profileFail("--gates and --profile are mutually exclusive",);
      }
      const name = args.profile.trim();
      if (name === "" || name.startsWith("--",)) {
        profileFail("--profile requires a profile name",);
      }
      if (!FEATURE_PROFILES.includes(name,)) {
        profileFail(`unknown profile ${JSON.stringify(name,)}`,);
      }
      profile = name;
    }

    configureConfig({
      mode: args.ci ? "ci" : args.fix ? "fix" : "plain",
      isReportLs: args.reportLs,
    },);
    configureContext({
      diffBase: args.diffBase ?? null,
      gatesFilter: gateFlags.gates,
      skipGatesFilter: gateFlags.skipGates,
      profile,
    },);

    // Load after configuration: gates.mjs applies the filter and bakes
    // DIFF_BASE-derived commands at its own module init.
    ({ checks, } = await import("./check/parallel/gates.mjs"));
    ({ ensureGpgWarm, gpgPrecheck, } = await import("./check/parallel/gpg.mjs"));
    ({ runNonBlockingChecks, } = await import("./check/parallel/nonblocking.mjs"));
    ({ ensurePlanArtifacts, } = await import("./check/parallel/plan-artifacts.mjs"));
    ({ cmdReportLs, } = await import("./check/parallel/report-ls.mjs"));
    ({ buildReport, reportResults, writeReport, } = await import("./check/parallel/report.mjs"));
    ({ runAllChecks, configureRunner, } = await import("./check/parallel/runner.mjs"));
    configureRunner({ jobs: args.jobs, },);

    await main(args,).catch((error,) => {
      console.error("error: Check runner failed:", error.message,);
      if (args.reportLs) { process.exit(1,); }
      writeReport(buildReport({
        exitCode: 1,
        checks: [{
          name: "check - runner",
          command: "bun run scripts/check-parallel.mjs",
          passed: false,
          exitCode: 1,
          durationMs: 0,
          truncated: false,
          output: error.message,
        },],
        nonBlocking: [],
        gpgPrecheck: gpgPrecheck.state,
      },),);
      process.exit(1,);
    },);
  })().catch((error,) => {
    console.error("error: Check runner failed:", error.message,);
    process.exit(1,);
  },);
}
