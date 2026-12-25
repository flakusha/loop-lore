// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Deterministic parser tests for the check runner's gate-filter flags.
 * No subprocess and no gate execution: parseGateFlags is pure, and the fail
 * callback records usage errors instead of exiting the test process.
 */
import { describe, expect, test, } from "bun:test";
import { parseGateFlags, } from "./gate-flags.mjs";

const DEFAULT = "e2e - browser (baseline)",
  BARE = ["bun", "check-parallel.mjs",];

function parse(argv, env = {},) {
  const errors = [];
  const result = parseGateFlags(argv, env, (msg,) => {
    errors.push(msg,);
  },);
  return { ...result, errors, };
}

describe("gate flag parsing — CHECK_DEFAULT_SKIP_GATES", () => {
  test("env default applies when no CLI gate flag is present", () => {
    expect(parse(BARE, { CHECK_DEFAULT_SKIP_GATES: DEFAULT, },),).toEqual({
      gates: null,
      skipGates: [DEFAULT,],
      errors: [],
    },);
  });

  test("--gates overrides the default skip", () => {
    expect(
      parse(["bun", "runner", "--gates", "format - dprint",], {
        CHECK_DEFAULT_SKIP_GATES: DEFAULT,
      },),
    ).toEqual({
      gates: ["format - dprint",],
      skipGates: null,
      errors: [],
    },);
  });

  test("--skip-gates replaces the default skip", () => {
    expect(
      parse(["bun", "runner", "--skip-gates=md - lint,coverage - per-module line %",], {
        CHECK_DEFAULT_SKIP_GATES: DEFAULT,
      },),
    ).toEqual({
      gates: null,
      skipGates: ["md - lint", "coverage - per-module line %",],
      errors: [],
    },);
  });

  test("both explicit flags still fail with the env default set", () => {
    const r = parse(
      ["bun", "runner", "--gates", "format - dprint", "--skip-gates", "md - lint",],
      { CHECK_DEFAULT_SKIP_GATES: DEFAULT, },
    );
    expect(r.errors,).toEqual([
      "error: --gates and --skip-gates are mutually exclusive",
    ],);
  });

  test("blank space-form flag suppresses the env default", () => {
    expect(parse(["bun", "runner", "--gates", "   ",], {
      CHECK_DEFAULT_SKIP_GATES: DEFAULT,
    },),).toEqual({
      gates: null,
      skipGates: null,
      errors: [],
    },);
  });

  test("empty env is inert and equals-form CSV parsing is unchanged", () => {
    expect(parse(BARE, { CHECK_DEFAULT_SKIP_GATES: "  ", },),).toEqual({
      gates: null,
      skipGates: null,
      errors: [],
    },);
    expect(parse(["bun", "runner", "--gates=format - dprint, md - lint",], {},),).toEqual({
      gates: ["format - dprint", "md - lint",],
      skipGates: null,
      errors: [],
    },);
  });

  test("bare trailing flag still reports the usage error", () => {
    expect(parse(["bun", "runner", "--skip-gates",], {},),).toEqual({
      gates: null,
      skipGates: null,
      errors: [
        "error: --skip-gates requires a comma-separated list of gate names",
      ],
    },);
  });
});
