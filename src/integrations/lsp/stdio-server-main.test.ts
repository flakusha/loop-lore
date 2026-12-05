// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * stdio-server-main.test.ts — the inbound LSP stdio server production
 * entrypoint (`main`).
 *
 * `main` resolves its own config + database + harness seams, so those are
 * pinned with `mock.module` doubles (ISOLATED-only: per-file module
 * registry) while the handler graph under test stays real. The refused boot
 * (disabled harness) and the admitted boot (stdio attach + ready log) run
 * here; everything between initialize and exit is covered by
 * stdio-server.test.ts against the same graph.
 *
 * Resource contract: no database, no ports, no child process. The admitted
 * boot attaches `process.stdin` listeners that never fire (no input flows)
 * and `process.exitCode` is restored in a finally, so a failed test cannot
 * poison siblings.
 */

import { afterEach, beforeEach, expect, mock, test, } from "bun:test";
import type { Config, } from "../../config/schema";
import { emitLimitHit, type LimitHitEvent, setLimitHitEventsEnabled, } from "../../generation/routing/limit-hit";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { main, } from "./stdio-server";

const logCalls: { level: string; message: string; meta?: Record<string, unknown> }[] = [];
const fakeLogger = new Proxy({}, {
  get: (_target: unknown, level: string | symbol,) => (...args: unknown[]) => {
    logCalls.push({
      level: String(level,),
      message: typeof args[0] === "string" ? args[0] : "",
      meta: typeof args[1] === "object" && args[1] !== null ? args[1] as Record<string, unknown> : undefined,
    },);

    // Chainable (getLogger().child(...) in migrate.ts et al).
    return fakeLogger;
  },
},);

let mainConfig: Config | null = null;
let bootRuntime: unknown = null;

if (ISOLATED) {
  mock.module("../../logger", () => ({
    createLogger: () => fakeLogger,
    getLogger: () => fakeLogger,
    setGlobalLogger: () => {},
    getChildLogger: () => fakeLogger,
    LoggerImpl: class {},
  }),);

  mock.module("../../config/load", () => ({
    loadConfig: () => {
      if (mainConfig === null) { throw new Error("stdio-server-main.test: mainConfig not seeded",); }
      return mainConfig;
    },
  }),);

  mock.module("../../db/index", () => ({
    getDatabase: () => ({}),
  }),);

  mock.module("../harness/admin-settings", () => ({
    initHarnessAdminSettings: () => {},
    applyStoredHarnessSettings: async () => {},
    getHarnessAdminFileConfig: () => ({ profiles: [], }),
  }),);

  mock.module("../harness/runtime", () => ({
    initHarnessRuntime: () => {},
    getHarnessRuntime: () => bootRuntime,
  }),);
}

describeOrSkip("inbound LSP stdio server main()", () => {
  beforeEach(() => {
    logCalls.length = 0;
    setLimitHitEventsEnabled(false,);
    bootRuntime = null;
    // Disabled harness: main refuses the boot before touching stdio.
    mainConfig = { harness: { acp: { enabled: false, profiles: [], }, }, } as unknown as Config;
  },);

  afterEach(() => {
    mainConfig = null;
    bootRuntime = null;
    setLimitHitEventsEnabled(false,);
  },);

  test("the disabled harness refuses the boot with exit code 1", async () => {
    const prevExitCode = process.exitCode ?? 0;
    let exitCodeAfter: string | number | null | undefined;
    try {
      await main();
      exitCodeAfter = process.exitCode;
    } finally {
      process.exitCode = prevExitCode;
    }

    expect(exitCodeAfter,).toBe(1,);
    expect(logCalls.some((call,) => call.level === "warn" && call.message.includes("refused to start",)),).toBe(true,);
  });

  test("an enabled harness attaches stdio and logs ready", async () => {
    bootRuntime = {};
    const prevExitCode = process.exitCode ?? 0;
    let exitCodeAfter: string | number | null | undefined;
    try {
      await main();
      exitCodeAfter = process.exitCode;
    } finally {
      process.stdin.removeAllListeners("data",);
      process.stdin.removeAllListeners("end",);
      process.exitCode = prevExitCode;
    }

    expect(exitCodeAfter,).toBe(prevExitCode,);
    expect(logCalls.some((call,) => call.level === "info" && call.message.includes("ready",)),).toBe(true,);
  });

  test("a tokenless initialize fed through stdin gets a framed error response", async () => {
    bootRuntime = {};
    const prevExitCode = process.exitCode ?? 0;
    const stdoutWrite = process.stdout.write.bind(process.stdout,);
    const captured: string[] = [];
    process.stdout.write = ((chunk: unknown,): boolean => {
      captured.push(String(chunk,),);
      return true;
    }) as typeof process.stdout.write;

    try {
      await main();
      const body = JSON.stringify({ jsonrpc: "2.0", id: 7, method: "initialize", params: {}, },);
      process.stdin.emit("data", Buffer.from(`Content-Length: ${Buffer.byteLength(body,)}\r\n\r\n${body}`,),);
      await new Promise((resolve,) => setTimeout(resolve, 25,));
    } finally {
      process.stdin.removeAllListeners("data",);
      process.stdin.removeAllListeners("end",);
      process.stdout.write = stdoutWrite;
      process.exitCode = prevExitCode;
    }

    const frame = captured.join("",);
    expect(frame,).toContain("Content-Length:",);
    expect(frame,).toContain("initialize requires initializationOptions.token",);
  });

  test("limit-hit emission follows routing.limitHitEvents (only true enables)", async () => {
    bootRuntime = {};
    const prevExitCode = process.exitCode ?? 0;
    const originalConfig = mainConfig;
    const event = {
      reason: "rate_limited",
      provider: "p",
      model: "p/model",
      task: "harness",
      turnId: "turn-lsp",
      resetAtMs: 1_234,
      prompt: "secret prompt text",
    } as LimitHitEvent;

    try {
      for (const flag of [undefined, false, true,] as const) {
        setLimitHitEventsEnabled(false,);
        logCalls.length = 0;
        mainConfig = {
          harness: { acp: { enabled: true, profiles: [], }, },
          ...(flag === undefined ? {} : { generation: { routing: { limitHitEvents: flag, }, }, }),
        } as unknown as Config;

        await main();
        process.stdin.removeAllListeners("data",);
        process.stdin.removeAllListeners("end",);

        emitLimitHit(event,);
        const hits = logCalls.filter((call,) => call.message === "harness limit hit");

        if (flag === true) {
          expect(hits,).toHaveLength(1,);
          expect(hits[0]?.meta,).toEqual({
            reason: "rate_limited",
            provider: "p",
            model: "p/model",
            task: "harness",
            turnId: "turn-lsp",
            resetAtMs: 1_234,
          },);

          expect(JSON.stringify(hits,),).not.toContain("secret prompt text",);
        } else {
          expect(hits,).toHaveLength(0,);
        }
      }
    } finally {
      process.stdin.removeAllListeners("data",);
      process.stdin.removeAllListeners("end",);
      process.exitCode = prevExitCode;
      mainConfig = originalConfig;
      setLimitHitEventsEnabled(false,);
    }
  });
},);
