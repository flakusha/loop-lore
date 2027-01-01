// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/load/safety.test.ts — solo run-mode policy matrix (negative cases)

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { DEV_RUN_MODE, RUN_MODE_ENV_VAR, } from "../run-mode";
import type { Config, } from "../schema";
import { createConfigSchema, } from "../schema-class";
import {
  soloModeDisallowedReason,
  validateAuthSafety,
} from "./safety";

function refusalMessage(runMode: "dev" | "not dev", authRequired: "set" | "unset",): string {
  return "AUTH POLICY: solo/demo mode (auth.required = false) is allowed only in " +
    "`bun dev` run mode with AUTH_REQUIRED unset " +
    `(run mode: ${runMode}, AUTH_REQUIRED: ${authRequired}). ` +
    "Fix: run the server with `bun dev` for solo mode, or set AUTH_REQUIRED=true " +
    "and configure AUTH_JWT_SECRET plus AUTH_ADMIN_USERNAME/AUTH_ADMIN_PASSWORD " +
    "for the first admin account.";
}

/** Run-mode values: the module recognises exactly one (`dev`); everything
 * else - unset, empty, unknown, case variants - is "not dev". */
const RUN_MODE_CASES: Array<{ label: string; value: string | undefined; expected: "dev" | "not dev" }> = [
  { label: "dev", value: DEV_RUN_MODE, expected: "dev", },
  { label: "unset", value: undefined, expected: "not dev", },
  { label: "empty string", value: "", expected: "not dev", },
  { label: "unknown value", value: "production", expected: "not dev", },
  { label: "wrong case", value: "DEV", expected: "not dev", },
  { label: "prefix match", value: "developer", expected: "not dev", },
];

/** AUTH_REQUIRED values; any presence (even "false") is an operator override. */
const AUTH_REQUIRED_CASES: Array<{ label: string; value: string | undefined; expected: "set" | "unset" }> = [
  { label: "unset", value: undefined, expected: "unset", },
  { label: `"true"`, value: "true", expected: "set", },
  { label: `"false"`, value: "false", expected: "set", },
  { label: `"1"`, value: "1", expected: "set", },
  { label: `"0"`, value: "0", expected: "set", },
];

describe("soloModeDisallowedReason matrix", () => {
  let savedEnv: Map<string, string | undefined>;

  beforeEach(() => {
    savedEnv = new Map([
      [RUN_MODE_ENV_VAR, process.env[RUN_MODE_ENV_VAR],],
      ["AUTH_REQUIRED", process.env.AUTH_REQUIRED,],
    ],);

    delete process.env[RUN_MODE_ENV_VAR];
    delete process.env.AUTH_REQUIRED;
  },);

  afterEach(() => {
    for (const [key, value,] of savedEnv) {
      if (value === undefined) { delete process.env[key]; }
      else { process.env[key] = value; }
    }
  },);

  for (const mode of RUN_MODE_CASES) {
    for (const auth of AUTH_REQUIRED_CASES) {
      test(`${mode.label} run mode x AUTH_REQUIRED ${auth.label}`, () => {
        if (mode.value === undefined) { delete process.env[RUN_MODE_ENV_VAR]; }
        else { process.env[RUN_MODE_ENV_VAR] = mode.value; }

        if (auth.value === undefined) { delete process.env.AUTH_REQUIRED; }
        else { process.env.AUTH_REQUIRED = auth.value; }

        const expected = mode.expected === "dev" && auth.expected === "unset"
          ? null
          : refusalMessage(mode.expected, auth.expected,);

        expect(soloModeDisallowedReason(),).toBe(expected,);
      });
    }
  }

  test("explicit authModeEnvExplicit=true disallows solo even with env unset", () => {
    process.env[RUN_MODE_ENV_VAR] = DEV_RUN_MODE;
    delete process.env.AUTH_REQUIRED;
    expect(soloModeDisallowedReason({ authModeEnvExplicit: true, },),)
      .toBe(refusalMessage("dev", "set",),);
  });

  test("explicit authModeEnvExplicit=false allows solo in dev with AUTH_REQUIRED set in env", () => {
    process.env[RUN_MODE_ENV_VAR] = DEV_RUN_MODE;
    process.env.AUTH_REQUIRED = "true";
    expect(soloModeDisallowedReason({ authModeEnvExplicit: false, },),).toBeNull();
  });
});

describe("solo run-mode refusal at the validateAuthSafety seam", () => {
  function soloConfig(overrides?: Partial<Config["auth"]>,): Config {
    const defaults = structuredClone(createConfigSchema().defaults,);
    Object.assign(defaults.auth, { required: false, ...overrides, },);
    return defaults;
  }

  let savedEnv: Map<string, string | undefined>;

  beforeEach(() => {
    savedEnv = new Map([
      [RUN_MODE_ENV_VAR, process.env[RUN_MODE_ENV_VAR],],
      ["AUTH_REQUIRED", process.env.AUTH_REQUIRED,],
    ],);

    delete process.env[RUN_MODE_ENV_VAR];
    delete process.env.AUTH_REQUIRED;
  },);

  afterEach(() => {
    for (const [key, value,] of savedEnv) {
      if (value === undefined) { delete process.env[key]; }
      else { process.env[key] = value; }
    }
  },);

  test("dev run mode with AUTH_REQUIRED=true refuses to boot solo", () => {
    process.env[RUN_MODE_ENV_VAR] = DEV_RUN_MODE;
    process.env.AUTH_REQUIRED = "true";
    expect(() => validateAuthSafety(soloConfig(),))
      .toThrow(refusalMessage("dev", "set",),);
  });

  test("run mode unset refuses to boot solo", () => {
    delete process.env[RUN_MODE_ENV_VAR];
    delete process.env.AUTH_REQUIRED;
    expect(() => validateAuthSafety(soloConfig(),))
      .toThrow(refusalMessage("not dev", "unset",),);
  });

  test("solo-disabled config never consults the solo policy", () => {
    // auth.required = true short-circuits before the solo policy; the matrix
    // above is irrelevant to this cell by contract.
    process.env[RUN_MODE_ENV_VAR] = "production";
    process.env.AUTH_REQUIRED = "true";
    expect(
      () => validateAuthSafety(soloConfig({ required: true, jwtSecret: "x".repeat(48,), },),),
    ).not.toThrow();
  });
});
