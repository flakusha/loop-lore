// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/cli/doctor.test.ts — `bun run doctor` CLI with injected checks.

import { beforeEach, describe, expect, test, } from "bun:test";
import { renderDoctorReport, } from "../assistant/commands/doctor";
import { createConfigSchema, } from "../config/schema-class";
import { createLogger, } from "../logger";
import type { SetupCheck, } from "../routes/setup/checks";
import {
  collectDoctorChecks,
  doctorExitCode,
  doctorJsonEnvelope,
  parseDoctorArgs,
  runDoctorReport,
} from "./doctor";

beforeEach(() => {
  createLogger({ level: "error", },);
},);

/** Deterministic check sets (no probe execution). */
const ALL_OK: SetupCheck[] = [
  { id: "env.pii", ok: true, },
  { id: "provider.health", ok: true, },
  { id: "smk", ok: true, },
];

const ONE_FAILING: SetupCheck[] = [
  { id: "env.pii", ok: true, },
  { id: "smk", ok: false, hint: "set SERVER_ENCRYPTION_KEY", },
  { id: "tls", ok: true, },
];

describe("parseDoctorArgs", () => {
  test("recognizes --json", () => {
    expect(parseDoctorArgs(["--json",],),).toEqual({ json: true, },);
  });

  test("defaults to human output", () => {
    expect(parseDoctorArgs([],),).toEqual({ json: false, },);
  });

  test("rejects unknown arguments", () => {
    expect(() => parseDoctorArgs(["--wat",],)).toThrow(/unknown argument/u,);
  });
});

describe("doctorExitCode", () => {
  test("0 when all checks are ok", () => {
    expect(doctorExitCode(ALL_OK,),).toBe(0,);
  });

  test("1 when any check fails", () => {
    expect(doctorExitCode(ONE_FAILING,),).toBe(1,);
  });

  test("0 for an empty check set", () => {
    expect(doctorExitCode([],),).toBe(0,);
  });
});

describe("runDoctorReport", () => {
  test("renders through renderDoctorReport verbatim (single renderer)", () => {
    let out = "";
    const code = runDoctorReport({
      checks: ONE_FAILING,
      json: false,
      write: (t,) => {
        out += t;
      },
    },);

    expect(code,).toBe(1,);
    expect(out,).toBe(`${renderDoctorReport(ONE_FAILING,)}\n`,);
    expect(out.indexOf("env.pii",),).toBeLessThan(out.indexOf("smk",),);
    expect(out.indexOf("smk",),).toBeLessThan(out.indexOf("tls",),);
  });

  test("preserves the injected id order", () => {
    let out = "";
    runDoctorReport({
      checks: ONE_FAILING,
      json: false,
      write: (t,) => {
        out += t;
      },
    },);

    const positions = ONE_FAILING.map((check,) => out.indexOf(check.id,));
    expect(positions,).toEqual([...positions,].sort((a, b,) => a - b),);
  });

  test("--json emits the lolo-style data envelope with stable order", () => {
    let out = "";
    const code = runDoctorReport({
      checks: ONE_FAILING,
      json: true,
      write: (t,) => {
        out += t;
      },
    },);

    expect(code,).toBe(1,);
    const parsed = JSON.parse(out,) as { data: { allOk: boolean; checks: SetupCheck[] } };
    expect(parsed.data.allOk,).toBe(false,);
    expect(parsed.data.checks.map((check,) => check.id),).toEqual(["env.pii", "smk", "tls",],);
  });

  test("doctorJsonEnvelope reports allOk true for a passing set", () => {
    const parsed = JSON.parse(doctorJsonEnvelope(ALL_OK,),) as { data: { allOk: boolean } };
    expect(parsed.data.allOk,).toBe(true,);
  });
});

describe("collectDoctorChecks", () => {
  test("returns the six stable setup check ids in the stable order", async () => {
    const checks = await collectDoctorChecks(createConfigSchema().defaults,);
    expect(checks.map((check,) => check.id),).toEqual(
      ["env.pii", "provider.health", "smk", "model.roles", "native", "tls",],
    );
  });
});
