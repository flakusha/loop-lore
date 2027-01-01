// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { homedir, } from "node:os";
import { join, } from "node:path";

import { safeJsonParse, } from "../utils";
import { setHarnessFetch, } from "./harness-client";
import {
  collectHarnessDoctor,
  formatHarnessDoctorHuman,
  harnessDoctorJsonEnvelope,
  type HarnessDoctorOptions,
  type HarnessDoctorReport,
  redactDoctorText,
  runHarnessDoctor,
} from "./harness-doctor";
import { collectHarnessHttpChecks, } from "./harness-doctor-http";
import { httpFailure, recordsFrom, } from "./harness-doctor-http-common";
import { runsCheck, statsCheck, } from "./harness-doctor-http-history";
import { collectHarnessLocalChecks, } from "./harness-doctor-local";
import {
  CHECK_REPORT_RELATIVE,
  DEFAULT_TIMEOUT_MS,
  MAX_DETAIL_CHARS,
  MAX_ERROR_CHARS,
} from "./harness-doctor-types";

const BASE = "http://harness-doctor.test";
const originalFetch = globalThis.fetch;
const SCRATCH_ROOT = join(process.cwd(), ".tmp",);
let dir = "";

interface RecordedCall {
  url: string;
  method: string;
  auth: string | null;
}

function stubFetch(handler: (url: string,) => Response | Promise<Response>,): RecordedCall[] {
  const calls: RecordedCall[] = [];
  const stub = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1],): Promise<Response> => {
      const url = String(input,);
      calls.push({
        url,
        method: init?.method ?? "GET",
        auth: new Headers(init?.headers,).get("authorization",),
      },);

      return handler(url,);
    },
    { preconnect: fetch.preconnect, },
  );

  setHarnessFetch(stub as typeof fetch,);
  return calls;
}

function healthyHandler(url: string,): Response {
  const path = new URL(url,).pathname;
  switch (path) {
    case "/api/v1/harness/settings":
      return Response.json({
        enabled: true,
        bootEnabled: true,
        runtimeComposed: true,
        repoAccessEnabled: false,
        profiles: [{ name: "omp", flavor: "omp", enabled: true, },],
      },);
    case "/api/v1/harness/models":
      return Response.json({
        items: [
          { profile: "omp", harness: "omp", model: "m1", source: "harness", capabilities: null, },
          { profile: "omp", harness: "omp", model: "m2", source: "static", capabilities: null, },
        ],
      },);
    case "/api/v1/harness/usage":
      return Response.json({
        items: [{
          profile: "omp",
          breakerOpen: false,
          breakerTrips: 0,
          breakerCooldownRemainingMs: 0,
          tokensPerDayCap: 100_000,
          rpmCap: 60,
        },],
      },);
    case "/api/v1/harness/stats":
      return Response.json({
        totals: { runs: 3, failures: 0, costUsd: 0.0123, tokensIn: 100, tokensOut: 50, avgMs: 200, },
      },);
    case "/api/v1/harness/queue":
      return Response.json({
        items: [],
        occupancy: { shared: { inUse: 0, ceiling: 4, }, byProfile: [{ profile: "omp", queued: 0, running: 0, },], },
      },);
    case "/api/v1/harness/runs":
      return Response.json({ items: [{ runId: "run-1", result: "ok", taskType: "chat", durationMs: 450, },], },);
    default:
      return Response.json({ error: "not found", }, { status: 404, },);
  }
}

function healthyOptions(extra: Partial<HarnessDoctorOptions> = {},): HarnessDoctorOptions {
  return {
    apiBase: BASE,
    token: "doctor-token",
    cwd: dir,
    checkReportPath: join(dir, ".tmp", "check-report.json",),
    execLogPath: null,
    statfs: () => ({ blocks: 100 * 1024, bsize: 1024 * 1024, bfree: 50 * 1024, bavail: 50 * 1024, }),
    runner: () => ({
      code: 0,
      stdout: "sec:u:4096:1:ABC123DEF456:0:0:::u:::scESC:::\nfpr:::::::::ABC123DEF456:\n",
      stderr: "",
    }),
    ...extra,
  };
}

function checkById(report: HarnessDoctorReport, id: string,) {
  const found = report.checks.find((entry,) => entry.id === id);
  expect(found,).toBeDefined();
  return found!;
}

beforeEach(() => {
  mkdirSync(SCRATCH_ROOT, { recursive: true, },);
  dir = mkdtempSync(join(SCRATCH_ROOT, "ll-harness-doctor-",),);
},);

afterEach(() => {
  setHarnessFetch(originalFetch,);
  rmSync(dir, { recursive: true, force: true, },);
},);

describe("lolo harness doctor", () => {
  test("probes harness endpoints and renders grouped JSON and text", async () => {
    const calls = stubFetch(healthyHandler,);
    mkdirSync(join(dir, ".tmp",), { recursive: true, },);
    writeFileSync(
      join(dir, ".tmp", "check-report.json",),
      JSON.stringify({
        passed: true,
        exitCode: 0,
        generatedAt: "2026-12-31T00:00:00Z",
        summary: { total: 2, passed: 2, failed: 0, skipped: 0, advisory: 0, },
      },),
      "utf8",
    );

    const logPath = join(dir, "executions.jsonl",);
    writeFileSync(logPath, "{}\n", "utf8",);

    const report = await collectHarnessDoctor(
      healthyOptions({ execLogPath: logPath, now: () => Date.now(), },),
    );

    expect(report.ok,).toBe(true,);
    expect(report.checks.map((entry,) => entry.group),).toEqual([
      "runtime",
      "profiles",
      "usage",
      "queue",
      "queue",
      "queue",
      "local",
      "local",
      "local",
      "local",
    ],);

    expect(checkById(report, "settings",).status,).toBe("ok",);
    expect(checkById(report, "models",).detail,).toContain("2 model(s) across 1 profile(s)",);
    expect(checkById(report, "usage",).detail,).toContain("caps omp 100000 tok/day/60 rpm",);
    expect(checkById(report, "stats",).detail,).toContain("runs 3, failures 0",);
    expect(checkById(report, "last-run",).detail,).toContain("last run ok: run-1 ok chat 450ms",);
    expect(checkById(report, "check-report",).detail,).toContain(
      ".tmp/check-report.json: passed; total 2, passed 2, failed 0",
    );

    expect(checkById(report, "gpg",).status,).toBe("ok",);
    expect(checkById(report, "disk",).status,).toBe("ok",);
    expect(checkById(report, "exec-log",).status,).toBe("ok",);

    expect(calls.map((call,) => call.url),).toEqual([
      `${BASE}/api/v1/harness/settings?refresh=1`,
      `${BASE}/api/v1/harness/models`,
      `${BASE}/api/v1/harness/usage`,
      `${BASE}/api/v1/harness/stats`,
      `${BASE}/api/v1/harness/queue?limit=20`,
      `${BASE}/api/v1/harness/runs?limit=10`,
    ],);

    for (const call of calls) {
      expect(call.method,).toBe("GET",);
      expect(call.auth,).toBe("Bearer doctor-token",);
    }

    let jsonOut = "";
    const jsonCode = await runHarnessDoctor({
      ...healthyOptions({ execLogPath: null, },),
      json: true,
      write: (text,) => {
        jsonOut += text;
      },
    },);

    expect(jsonCode,).toBe(0,);
    const parsed = safeJsonParse<{ data?: HarnessDoctorReport }>(jsonOut,);
    expect(parsed.ok,).toBe(true,);
    if (parsed.ok) {
      expect(parsed.value.data?.ok,).toBe(true,);
      expect(parsed.value.data?.checks.length,).toBe(10,);
      expect(new Set(parsed.value.data?.checks.map((entry,) => entry.group),),).toEqual(
        new Set(["runtime", "profiles", "usage", "queue", "local",],),
      );
    }

    const human = formatHarnessDoctorHuman(report,);
    expect(human,).toContain("Runtime / settings",);
    expect(human,).toContain("Profiles / models",);
    expect(human,).toContain("Usage / breakers / quotas",);
    expect(human,).toContain("Queue / stats",);
    expect(human,).toContain("Local readiness",);
    expect(human,).toContain("  [ok] settings:",);
    expect(harnessDoctorJsonEnvelope(report,),).toStartWith('{"data":',);
  });

  test("403 and 401 degrade to unauthorized failures with redaction", async () => {
    const home = homedir();
    stubFetch((url,) => {
      const isSettings = new URL(url,).pathname.endsWith("/settings",);
      return Response.json({
        error: `denied Bearer super-secret-token at ${home}/.ssh/id_ed25519 api_key=top-secret`,
      }, { status: isSettings ? 401 : 403, },);
    },);

    const report = await collectHarnessDoctor(healthyOptions(),);
    expect(report.ok,).toBe(false,);
    const settings = checkById(report, "settings",);
    expect(settings.status,).toBe("fail",);
    expect(settings.detail,).toContain("unauthorized (HTTP 401)",);
    const models = checkById(report, "models",);
    expect(models.status,).toBe("fail",);
    expect(models.detail,).toContain("unauthorized (HTTP 403)",);
    expect(checkById(report, "usage",).detail,).not.toContain("profiles 0",);

    const rendered = JSON.stringify(report,);
    expect(rendered,).not.toContain("super-secret-token",);
    expect(rendered,).not.toContain("top-secret",);
    expect(rendered,).not.toContain(home,);
    expect(rendered,).toContain("~/.ssh/id_ed25519",);

    let out = "";
    const code = await runHarnessDoctor({
      ...healthyOptions(),
      json: true,
      write: (text,) => {
        out += text;
      },
    },);

    expect(code,).toBe(1,);
    const parsed = safeJsonParse<{ data?: HarnessDoctorReport }>(out,);
    expect(parsed.ok && parsed.value.data?.ok,).toBe(false,);
  });

  test("503 maps to skipped and network/timeout to unreachable without fabricated zeros", async () => {
    stubFetch(() => Response.json({ error: "harness runtime is not composed", }, { status: 503, },));
    const degraded = await collectHarnessDoctor(healthyOptions(),);
    expect(degraded.ok,).toBe(true,);
    for (const id of ["settings", "models", "usage", "stats", "queue", "last-run",]) {
      const entry = checkById(degraded, id,);
      expect(entry.status,).toBe("skipped",);
      expect(entry.detail,).toContain("harness runtime not composed (HTTP 503)",);
    }

    const rendered = JSON.stringify(degraded,);
    expect(rendered,).not.toContain("profiles 0",);
    expect(rendered,).not.toContain("0 model(s)",);
    expect(rendered,).not.toContain("runs 0",);

    let text = "";
    const skippedCode = await runHarnessDoctor({
      ...healthyOptions(),
      json: false,
      write: (value,) => {
        text += value;
      },
    },);

    expect(skippedCode,).toBe(0,);
    expect(text,).toContain("[skipped] models: harness runtime not composed (HTTP 503)",);

    for (const message of ["fetch failed", "The operation was aborted due to timeout",]) {
      setHarnessFetch(
        (async () => {
          throw new Error(message,);
        }) as unknown as typeof fetch,
      );

      const unreachable = await collectHarnessDoctor(healthyOptions(),);
      expect(unreachable.ok,).toBe(false,);
      const models = checkById(unreachable, "models",);
      expect(models.status,).toBe("fail",);
      expect(models.detail,).toContain("unreachable",);
    }
  });

  test("check report missing is skipped; present fixtures summarize counts and failures", async () => {
    stubFetch(healthyHandler,);
    const missing = await collectHarnessDoctor(healthyOptions(),);
    const missingEntry = checkById(missing, "check-report",);
    expect(missingEntry.status,).toBe("skipped",);
    expect(missingEntry.detail,).toContain("no check report at .tmp/check-report.json",);
    expect(missingEntry.detail,).not.toContain("passed 0",);
    expect(missingEntry.detail,).not.toContain("failed 0",);

    mkdirSync(join(dir, ".tmp",), { recursive: true, },);
    const reportPath = join(dir, ".tmp", "check-report.json",);
    writeFileSync(
      reportPath,
      JSON.stringify({
        passed: true,
        exitCode: 0,
        summary: { total: 5, passed: 4, skipped: 1, advisory: 0, failed: 0, },
      },),
      "utf8",
    );

    const passing = checkById(await collectHarnessDoctor(healthyOptions(),), "check-report",);
    expect(passing.status,).toBe("ok",);
    expect(passing.detail,).toContain("total 5, passed 4, failed 0, skipped 1, advisory 0",);

    writeFileSync(
      reportPath,
      JSON.stringify({ passed: false, exitCode: 1, summary: { total: 3, passed: 1, failed: 2, }, },),
      "utf8",
    );

    const failing = checkById(await collectHarnessDoctor(healthyOptions(),), "check-report",);
    expect(failing.status,).toBe("warn",);
    expect(failing.detail,).toContain(": failed; total 3, passed 1, failed 2",);
  });

  test("local gpg, disk and exec-log probes report readiness with injectable seams", async () => {
    stubFetch(healthyHandler,);

    const noGpg = checkById(
      await collectHarnessDoctor(healthyOptions({
        runner: () => ({ code: null, stdout: "", stderr: "", spawnError: "spawnSync gpg ENOENT", }),
      },),),
      "gpg",
    );

    expect(noGpg.status,).toBe("skipped",);
    expect(noGpg.detail,).toBe("gpg not installed",);

    let callCount = 0;
    const cold = checkById(
      await collectHarnessDoctor(healthyOptions({
        runner: () => {
          callCount += 1;
          if (callCount === 1) {
            return {
              code: 0,
              stdout: "sec:u:4096:1:ABC123DEF456:0:0:::u:::scESC:::\n",
              stderr: "",
            };
          }

          return {
            code: 2,
            stdout: "",
            stderr: "gpg: signing failed: Inappropriate ioctl for device",
          };
        },
      },),),
      "gpg",
    );

    expect(cold.status,).toBe("warn",);
    expect(cold.detail,).toBe("signing key cold (pinentry required)",);
    expect(cold.detail,).not.toContain("ABC123DEF456",);

    const lowDisk = checkById(
      await collectHarnessDoctor(healthyOptions({
        statfs: () => ({ blocks: 20 * 1024, bsize: 1024 * 1024, bfree: 1024, bavail: 1024, }),
      },),),
      "disk",
    );

    expect(lowDisk.status,).toBe("fail",);
    expect(lowDisk.detail,).toContain("free 1.0 GiB of 20.0 GiB",);

    const noDisk = checkById(
      await collectHarnessDoctor(healthyOptions({
        statfs: () => {
          throw new Error("statfs unavailable",);
        },
      },),),
      "disk",
    );

    expect(noDisk.status,).toBe("skipped",);
    expect(noDisk.detail,).toContain("disk free unavailable",);

    const logPath = join(dir, "executions.jsonl",);
    writeFileSync(logPath, "{}\n", "utf8",);
    const freshLog = checkById(
      await collectHarnessDoctor(healthyOptions({ execLogPath: logPath, now: () => Date.now(), },),),
      "exec-log",
    );

    expect(freshLog.status,).toBe("ok",);
    expect(freshLog.detail,).toContain("exec log present at executions.jsonl",);

    const staleLog = checkById(
      await collectHarnessDoctor(healthyOptions({
        execLogPath: logPath,
        now: () => Date.now() + 8 * 24 * 60 * 60 * 1000,
      },),),
      "exec-log",
    );

    expect(staleLog.status,).toBe("warn",);
    expect(staleLog.detail,).toContain("stale",);

    const missingLog = checkById(
      await collectHarnessDoctor(healthyOptions({ execLogPath: join(dir, "missing.jsonl",), },),),
      "exec-log",
    );

    expect(missingLog.status,).toBe("skipped",);
    expect(missingLog.detail,).toContain("no harness exec log",);
  });

  test("warns on open breakers, failures and digests the last-run failure", async () => {
    stubFetch((url,) => {
      const path = new URL(url,).pathname;
      if (path === "/api/v1/harness/usage") {
        return Response.json({
          items: [{
            profile: "omp",
            breakerOpen: true,
            breakerTrips: 2,
            breakerCooldownRemainingMs: 5_000,
            tokensPerDayCap: null,
            rpmCap: null,
          },],
        },);
      }

      if (path === "/api/v1/harness/stats") {
        return Response.json({ totals: { runs: 4, failures: 2, costUsd: 0.5, tokensIn: 10, tokensOut: 5, }, },);
      }

      if (path === "/api/v1/harness/queue") {
        return Response.json({
          items: [{ status: "failed", },],
          occupancy: { shared: { inUse: 4, ceiling: 4, }, byProfile: [], },
        },);
      }

      if (path === "/api/v1/harness/runs") {
        return Response.json({
          items: [
            {
              runId: "run-2",
              result: "error",
              taskType: "codex",
              durationMs: 900,
              error: "Bearer secret-token failed at 127.0.0.1",
            },
            { runId: "run-1", result: "ok", taskType: "chat", durationMs: 100, error: null, },
          ],
        },);
      }

      return healthyHandler(url,);
    },);

    const report = await collectHarnessDoctor(healthyOptions(),);
    expect(report.ok,).toBe(true,);
    const usage = checkById(report, "usage",);
    expect(usage.status,).toBe("warn",);
    expect(usage.detail,).toContain("breakers open 1: omp (5s)",);
    const stats = checkById(report, "stats",);
    expect(stats.status,).toBe("warn",);
    expect(stats.detail,).toContain("failures 2",);
    const queue = checkById(report, "queue",);
    expect(queue.status,).toBe("warn",);
    expect(queue.detail,).toContain("shared 4/4",);
    const lastRun = checkById(report, "last-run",);
    expect(lastRun.status,).toBe("warn",);
    expect(lastRun.detail,).toContain("last run failed: run-2 error codex 900ms",);
    expect(lastRun.detail,).not.toContain("secret-token",);

    stubFetch((url,) => {
      const path = new URL(url,).pathname;
      if (path === "/api/v1/harness/runs") {
        return Response.json({
          items: [
            { runId: "run-3", result: "ok", taskType: "chat", durationMs: 50, error: null, },
            { runId: "run-2", result: "timeout", taskType: "codex", durationMs: 300, error: "timed out", },
          ],
        },);
      }

      return healthyHandler(url,);
    },);

    const earlierFailure = checkById(await collectHarnessDoctor(healthyOptions(),), "last-run",);
    expect(earlierFailure.status,).toBe("warn",);
    expect(earlierFailure.detail,).toContain("last run ok: run-3 ok chat 50ms",);
    expect(earlierFailure.detail,).toContain("most recent failure: run-2 timeout codex 300ms - timed out",);
  });

  test("redactDoctorText strips secrets and home paths and caps length", () => {
    const home = homedir();
    const redacted = redactDoctorText(
      `Bearer abc.def.ghi at ${home}/work token=raw-secret sk-1234567890abcdef ${"x".repeat(500,)}`,
    );

    expect(redacted,).toContain("Bearer <redacted>",);
    expect(redacted,).toContain("~/work",);
    expect(redacted,).toContain("token=<redacted>",);
    expect(redacted,).toContain("<redacted>",);
    expect(redacted,).not.toContain("abc.def.ghi",);
    expect(redacted,).not.toContain("raw-secret",);
    expect(redacted,).not.toContain("sk-1234567890abcdef",);
    expect(redacted,).not.toContain(home,);
    expect(redacted.length,).toBeLessThanOrEqual(240,);
    expect(redacted.endsWith("...",),).toBe(true,);
  });

  test("settings enabled without a composed runtime is a hard failure", async () => {
    stubFetch((url,) => {
      const path = new URL(url,).pathname;
      if (path === "/api/v1/harness/settings") {
        return Response.json({
          enabled: true,
          bootEnabled: false,
          runtimeComposed: false,
          restartRequired: true,
          profiles: [],
        },);
      }

      return Response.json({ error: "harness runtime is not composed", }, { status: 503, },);
    },);

    const report = await collectHarnessDoctor(healthyOptions(),);
    expect(report.ok,).toBe(false,);
    const settings = checkById(report, "settings",);
    expect(settings.status,).toBe("fail",);
    expect(settings.detail,).toContain("restart required",);
  });
});

describe("harness doctor probe helpers", () => {
  test("httpFailure maps auth, composition, unavailable and network failures", () => {
    const forbidden = httpFailure("runtime", "settings", { error: "Bearer secret", status: 403, },);
    expect(forbidden.status,).toBe("fail",);
    expect(forbidden.detail,).toContain("unauthorized (HTTP 403)",);
    expect(forbidden.detail,).not.toContain("secret",);

    const notComposed = httpFailure("runtime", "settings", { error: "not composed", status: 503, },);
    expect(notComposed.status,).toBe("skipped",);
    expect(notComposed.detail,).toContain("HTTP 503",);

    const missing = httpFailure("runtime", "settings", { error: "missing", status: 404, },);
    expect(missing.status,).toBe("skipped",);
    expect(missing.detail,).toContain("HTTP 404",);

    const server = httpFailure("runtime", "settings", { error: "boom", status: 500, },);
    expect(server.status,).toBe("fail",);
    expect(server.detail,).toContain("HTTP 500",);

    const offline = httpFailure("runtime", "settings", { error: "ECONNREFUSED", },);
    expect(offline.status,).toBe("fail",);
    expect(offline.detail,).toContain("unreachable",);
  });

  test("recordsFrom only returns record arrays", () => {
    expect(recordsFrom({ items: [{ a: 1, }, "x",], }, "items",),).toEqual([{ a: 1, },],);
    expect(recordsFrom({ items: "nope", }, "items",),).toBeUndefined();
    expect(recordsFrom(null, "items",),).toBeUndefined();
  });

  test("statsCheck and runsCheck summarize queue history diagnostics", () => {
    const stats = statsCheck({
      ok: true,
      data: { totals: { runs: 2, failures: 1, costUsd: 0.5, tokensIn: 10, tokensOut: 20, }, },
    },);

    expect(stats.status,).toBe("warn",);
    expect(stats.detail,).toBe("runs 2, failures 1, cost $0.5000, tokens 10/20",);
    expect(statsCheck({ ok: true, data: { totals: {}, }, },).detail,).toBe("stats totals missing",);
    expect(statsCheck({ ok: true, data: {}, },).detail,).toBe("unexpected stats response shape",);

    const failedRun = runsCheck({
      ok: true,
      data: {
        items: [{ runId: "run-2", result: "error", taskType: "chat", error: "x".repeat(200,), },],
      },
    },);

    expect(failedRun.status,).toBe("warn",);
    expect(failedRun.detail,).toContain("last run failed: run-2 error chat",);
    expect(failedRun.detail.length,).toBeLessThanOrEqual(MAX_DETAIL_CHARS,);
    expect(runsCheck({ ok: true, data: { items: [], }, },).status,).toBe("skipped",);
    const allOk = runsCheck({
      ok: true,
      data: { items: [{ runId: "run-1", result: "ok", taskType: "chat", durationMs: 5, },], },
    },);

    expect(allOk.status,).toBe("ok",);
    expect(allOk.detail,).toContain("no failures in 1 recent run(s)",);
  });

  test("collectHarnessHttpChecks and collectHarnessLocalChecks run probes", async () => {
    stubFetch(healthyHandler,);
    const httpChecks = await collectHarnessHttpChecks(healthyOptions(),);
    expect(httpChecks.length,).toBe(6,);
    expect(httpChecks.some((entry,) => entry.id === "stats"),).toBe(true,);

    const localChecks = collectHarnessLocalChecks(healthyOptions(), dir,);
    expect(localChecks.length,).toBe(4,);
    expect(localChecks.map((entry,) => entry.id),).toContain("gpg",);
    expect(localChecks.map((entry,) => entry.id),).toContain("disk",);
    expect(localChecks.map((entry,) => entry.id),).toContain("exec-log",);
  });

  test("local probes cover unreadable fixtures and alternate gpg/disk failures", () => {
    stubFetch(healthyHandler,);

    const reportPath = join(dir, ".tmp", "check-report.json",);
    mkdirSync(reportPath, { recursive: true, },);
    const unreadableReport = collectHarnessLocalChecks(healthyOptions(), dir,).find((c,) => c.id === "check-report");
    expect(unreadableReport?.status,).toBe("warn",);
    expect(unreadableReport?.detail,).toContain("unreadable",);

    rmSync(reportPath, { recursive: true, force: true, },);
    writeFileSync(reportPath, "not-json", "utf8",);
    const invalidReport = collectHarnessLocalChecks(healthyOptions(), dir,).find((c,) => c.id === "check-report");
    expect(invalidReport?.status,).toBe("warn",);
    expect(invalidReport?.detail,).toContain("not valid JSON",);

    const noSecretKey = collectHarnessLocalChecks(
      healthyOptions({
        runner: () => ({ code: 2, stdout: "", stderr: "gpg: no secret keys found", }),
      },),
      dir,
    ).find((c,) => c.id === "gpg");

    expect(noSecretKey?.status,).toBe("skipped",);
    expect(noSecretKey?.detail,).toBe("no secret key configured",);

    const gpgExit = collectHarnessLocalChecks(
      healthyOptions({
        runner: () => ({ code: 2, stdout: "", stderr: "gpg: fatal error", }),
      },),
      dir,
    ).find((c,) => c.id === "gpg");

    expect(gpgExit?.status,).toBe("warn",);
    expect(gpgExit?.detail,).toContain("gpg unavailable (exit 2)",);

    const thrown = collectHarnessLocalChecks(
      healthyOptions({
        runner: () => {
          throw new Error("spawn failed",);
        },
      },),
      dir,
    ).find((c,) => c.id === "gpg");

    expect(thrown?.status,).toBe("warn",);
    expect(thrown?.detail,).toBe("gpg probe could not be started",);

    let runnerCalls = 0;
    const signCrash = collectHarnessLocalChecks(
      healthyOptions({
        runner: () => {
          runnerCalls += 1;
          return runnerCalls === 1
            ? { code: 0, stdout: "sec:u:1:2:KEYID:0:0:::u:::\n", stderr: "", }
            : { code: null, stdout: "", stderr: "", spawnError: "closed", };
        },
      },),
      dir,
    ).find((c,) => c.id === "gpg");

    expect(signCrash?.status,).toBe("warn",);
    expect(signCrash?.detail,).toContain("signing probe could not start",);

    runnerCalls = 0;
    const signFailed = collectHarnessLocalChecks(
      healthyOptions({
        runner: () => {
          runnerCalls += 1;
          return runnerCalls === 1
            ? { code: 0, stdout: "sec:u:1:2:KEYID:0:0:::u:::\n", stderr: "", }
            : { code: 2, stdout: "", stderr: "gpg: signing failed", };
        },
      },),
      dir,
    ).find((c,) => c.id === "gpg");

    expect(signFailed?.status,).toBe("warn",);
    expect(signFailed?.detail,).toContain("signing probe failed (exit 2)",);

    const invalidDisk = collectHarnessLocalChecks(
      healthyOptions({
        statfs: () => ({} as ReturnType<NonNullable<HarnessDoctorOptions["statfs"]>>),
      },),
      dir,
    ).find((c,) => c.id === "disk");

    expect(invalidDisk?.status,).toBe("skipped",);
    expect(invalidDisk?.detail,).toContain("invalid statfs result",);

    const unreadableLog = collectHarnessLocalChecks(
      healthyOptions({ execLogPath: join(reportPath, "child",), },),
      dir,
    ).find((c,) => c.id === "exec-log");

    expect(unreadableLog?.status,).toBe("warn",);
    expect(unreadableLog?.detail,).toContain("exec log unreadable",);
  });

  test("doctor constants pin documented bounds and report path", () => {
    expect(CHECK_REPORT_RELATIVE,).toBe(".tmp/check-report.json",);
    expect(DEFAULT_TIMEOUT_MS,).toBe(5_000,);
    expect(MAX_DETAIL_CHARS,).toBe(240,);
    expect(MAX_ERROR_CHARS,).toBe(120,);
  });
});
