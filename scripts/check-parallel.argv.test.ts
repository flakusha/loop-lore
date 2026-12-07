// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Spawn tests for the entry point's single-parse argv contract. Error paths
 * exit before the gate sweep, so no gate runs and no GPG pinentry is needed.
 * Following docs/spec/cli-tooling.md: assert brief + exit code / substring,
 * never snapshot whole --help output.
 */
import { describe, expect, test, } from "bun:test";

const SCRIPT = new URL("./check-parallel.mjs", import.meta.url,).pathname;
const ROOT = new URL("..", import.meta.url,).pathname;
const BASE_ENV = { ...process.env, };
delete BASE_ENV.CHECK_DEFAULT_SKIP_GATES;
delete BASE_ENV.CHECK_JOBS;

function spawnCheck(args: string[], env: Record<string, string> = {},) {
  const result = Bun.spawnSync({
    cmd: [process.execPath, SCRIPT, ...args,],
    cwd: ROOT,
    env: { ...BASE_ENV, ...env, },
    stdout: "pipe",
    stderr: "pipe",
  },);
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

describe("check-parallel argv (parsed once at the entry point)", () => {
  test("--help is generated and exits 0", () => {
    const r = spawnCheck(["--help",],);
    expect(r.exitCode,).toBe(0,);
    expect(r.stdout,).toContain("Usage: check",);
    expect(r.stdout,).toContain("--skip-gates",);
    expect(r.stdout,).toContain("--profile",);
  });

  test("unknown option is a usage error (exit 2)", () => {
    const r = spawnCheck(["--not-a-flag",],);
    expect(r.exitCode,).toBe(2,);
    expect(r.stderr,).toContain("Unexpected option or argument",);
  });

  test("--gates and --skip-gates stay mutually exclusive", () => {
    const r = spawnCheck(["--gates", "size - check", "--skip-gates", "md - lint",],);
    expect(r.exitCode,).toBe(2,);
    expect(r.stderr,).toContain("error: --gates and --skip-gates are mutually exclusive",);
  });

  test("--gates and --profile stay mutually exclusive", () => {
    const r = spawnCheck(["--gates", "size - check", "--profile", "full",],);
    expect(r.exitCode,).toBe(2,);
    expect(r.stderr,).toContain("error: --gates and --profile are mutually exclusive",);
    expect(r.stderr,).toContain("valid profiles: full, business-only",);
  });

  test("unknown and blank profiles are usage errors", () => {
    const bad = spawnCheck(["--profile", "bogus",],);
    expect(bad.exitCode,).toBe(2,);
    expect(bad.stderr,).toContain('error: unknown profile "bogus"',);
    const blank = spawnCheck(["--profile=",],);
    expect(blank.exitCode,).toBe(2,);
    expect(blank.stderr,).toContain("error: --profile requires a profile name",);
  });

  test("--diff-base is consumed (invalid ref is a usage error)", () => {
    const r = spawnCheck(["--diff-base", "no-such-ref-1205",],);
    expect(r.exitCode,).toBe(2,);
    expect(r.stderr,).toContain("is not a ref git can diff",);
  });

  test("--gates and --skip-gates are consumed by the gate table", () => {
    for (const flag of ["--gates", "--skip-gates",]) {
      const r = spawnCheck([flag, "bogus-gate",],);
      expect(r.exitCode,).toBe(2,);
      expect(r.stderr,).toContain('error: unknown gate name(s): "bogus-gate"',);
    }
  });

  test("CHECK_DEFAULT_SKIP_GATES applies only when no CLI gate flag is present", () => {
    const envOnly = spawnCheck([], { CHECK_DEFAULT_SKIP_GATES: "env-bogus-gate", },);
    expect(envOnly.exitCode,).toBe(2,);
    expect(envOnly.stderr,).toContain('error: unknown gate name(s): "env-bogus-gate"',);

    const overridden = spawnCheck(["--gates", "cli-bogus-gate",], {
      CHECK_DEFAULT_SKIP_GATES: "env-bogus-gate",
    },);
    expect(overridden.exitCode,).toBe(2,);
    expect(overridden.stderr,).toContain('error: unknown gate name(s): "cli-bogus-gate"',);
    expect(overridden.stderr,).not.toContain("env-bogus-gate",);
  });

  test("--profile composes with --skip-gates only", () => {
    const r = spawnCheck(["--profile=full", "--skip-gates", "bogus-gate",],);
    expect(r.exitCode,).toBe(2,);
    expect(r.stderr,).toContain('error: unknown gate name(s): "bogus-gate"',);
  });

  test("--jobs invalid value warns and falls back to 4", () => {
    const r = spawnCheck(["--jobs", "nope", "--report-ls",],);
    expect(r.exitCode,).toBe(0,);
    expect(r.stderr,).toContain(
      'warn: Invalid --jobs/CHECK_JOBS value "nope"; falling back to 4.',
    );
  });

  test("--jobs --report-ls keeps the flag and short-circuits", () => {
    const r = spawnCheck(["--jobs", "--report-ls",],);
    expect(r.exitCode,).toBe(0,);
    expect(r.stdout,).toContain("=== Check reports across worktrees ===",);
    expect(r.stderr,).not.toContain("Invalid --jobs",);
  });

  test("bare --gates and bare --profile keep the legacy usage messages", () => {
    const gates = spawnCheck(["--gates",],);
    expect(gates.exitCode,).toBe(2,);
    expect(gates.stderr,).toContain(
      "error: --gates requires a comma-separated list of gate names",
    );

    const profile = spawnCheck(["--profile",],);
    expect(profile.exitCode,).toBe(2,);
    expect(profile.stderr,).toContain("error: --profile requires a profile name",);
    expect(profile.stderr,).toContain("valid profiles: full, business-only",);
  });

  test("--report-ls still short-circuits the gate sweep", () => {
    const r = spawnCheck(["--report-ls",],);
    expect(r.exitCode,).toBe(0,);
    expect(r.stdout,).toContain("=== Check reports across worktrees ===",);
  });
});
