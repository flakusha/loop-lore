// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/cli/doctor.test.ts — `bun run doctor` with injected startup reports.

import { Database, } from "bun:sqlite";
import { beforeEach, describe, expect, test, } from "bun:test";
import { Kysely, } from "kysely";
import { renderDoctorReport, } from "../assistant/commands/doctor";
import { renderMessage, } from "../assistant/commands/i18n/system-message";
import { createConfigSchema, } from "../config/schema-class";
import { createSqliteDialect, } from "../db";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createI18nContext, } from "../middleware/i18n";
import type { StartupCheck, StartupReport, } from "../server/startup-checks";
import {
  collectDoctorChecks,
  doctorExitCode,
  doctorJsonEnvelope,
  doctorParser,
  runDoctorReport,
} from "./doctor";
import { runScript, } from "./parser";

beforeEach(() => {
  createLogger({ level: "error", },);
},);

/** Build a report from a check list; all probes are injected (no execution). */
function report(checks: StartupCheck[],): StartupReport {
  return {
    checks,
    paths: { instanceDir: "/state/instance", db: "/state/instance/loop-lore.db", },
    pending: [],
    failures: checks.filter((c,) => !c.ok).map((c,) => c.id),
    requiredOk: !checks.some((c,) => c.required && !c.ok),
    ready: true,
  };
}

const ALL_OK = report([
  { id: "env.pii", ok: true, required: true, },
  { id: "provider.health", ok: true, required: false, },
  { id: "smk", ok: true, required: true, },
],);

const ONE_FAILING = report([
  { id: "env.pii", ok: true, required: true, },
  { id: "smk", ok: false, required: true, hint: "set SERVER_ENCRYPTION_KEY", },
  { id: "tls", ok: true, required: false, },
],);

describe("doctorParser", () => {
  test("recognizes --json", () => {
    expect(runScript(doctorParser, { args: ["--json",], },),).toEqual({ json: true, },);
  });

  test("defaults to human output", () => {
    expect(runScript(doctorParser, { args: [], },),).toEqual({ json: false, },);
  });
});

describe("doctorExitCode", () => {
  test("0 when all required checks are ok", () => {
    expect(doctorExitCode(ALL_OK,),).toBe(0,);
  });

  test("1 when a required check fails", () => {
    expect(doctorExitCode(ONE_FAILING,),).toBe(1,);
  });

  test("0 when only optional-configured checks fail", () => {
    expect(doctorExitCode(report([
      { id: "provider.health", ok: false, required: false, hint: "no provider configured", },
      { id: "model.roles", ok: false, required: false, hint: "no main role", },
    ],),),).toBe(0,);
  });

  test("0 for an empty check set", () => {
    expect(doctorExitCode(report([],),),).toBe(0,);
  });
});

describe("runDoctorReport", () => {
  test("renders through renderDoctorReport verbatim (single renderer)", () => {
    let out = "";
    const code = runDoctorReport({
      report: ONE_FAILING,
      json: false,
      write: (t,) => {
        out += t;
      },
    },);

    expect(code,).toBe(1,);
    expect(out,).toBe(`${renderMessage(renderDoctorReport(ONE_FAILING.checks,), createI18nContext("en",).t,)}\n`,);
    expect(out.indexOf("env.pii",),).toBeLessThan(out.indexOf("smk",),);
  });

  test("--json emits the data envelope with resolved paths", () => {
    let out = "";
    const code = runDoctorReport({
      report: ONE_FAILING,
      json: true,
      write: (t,) => {
        out += t;
      },
    },);

    expect(code,).toBe(1,);
    const parsed = JSON.parse(out,) as {
      data: { allOk: boolean; paths: Record<string, string>; checks: StartupCheck[] };
    };

    expect(parsed.data.allOk,).toBe(false,);
    expect(parsed.data.paths.instanceDir,).toBe("/state/instance",);
    expect(parsed.data.checks.map((check,) => check.id),).toEqual(["env.pii", "smk", "tls",],);
  });

  test("doctorJsonEnvelope reports allOk true for a passing set", () => {
    const parsed = JSON.parse(doctorJsonEnvelope(ALL_OK,),) as { data: { allOk: boolean } };
    expect(parsed.data.allOk,).toBe(true,);
  });
});

describe("collectDoctorChecks", () => {
  test("reports every startup activity through the shared module", async () => {
    const sqlite = new Database(":memory:",);
    const db = new Kysely<DB>({ dialect: createSqliteDialect(sqlite,), },);
    try {
      const result = await collectDoctorChecks(createConfigSchema().defaults, db,);
      expect(result.checks.map((check,) => check.id),).toContain("db.schema",);
      expect(result.checks.map((check,) => check.id),).toContain("frontend.build",);
      expect(result.checks.map((check,) => check.id),).toContain("watchdog",);
      expect(result.paths.instanceDir,).toBeTruthy();
    } finally {
      await db.destroy();
    }
  });
});
