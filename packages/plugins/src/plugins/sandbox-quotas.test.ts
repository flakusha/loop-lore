// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Boundary tests for P2.3 sandbox quotas/kill policy. Each test owns fresh
 * gitignored .tmp directories and restores the global logger; no ports, no DB,
 * no registry entries, no process-wide quota leaks. Safe under bun test --isolate.
 */

import { getLogger, type Logger, setGlobalLogger, } from "@loop-lore/core/logger";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { resolveSandboxCallLimits, } from "./sandbox-policy";
import { DEFAULT_SANDBOX_QUOTAS, getSandboxQuotas, runSandboxedTool, setSandboxQuotas, } from "./sandbox-runner";
import type { ToolDefinition, ToolExecutionContext, } from "./types";
import type { ToolOwner, } from "./worker-host";

interface WarnRecord {
  message: string;
  meta?: Record<string, unknown>;
}

const dirs: string[] = [];
const warnings: WarnRecord[] = [];
let priorLogger: Logger | null = null;

const ctx = (): ToolExecutionContext => ({
  actorId: "actor-1",
  chatId: "chat-1",
  db: {} as ToolExecutionContext["db"],
});

const body = (result: { isError?: boolean; content: string },): Record<string, unknown> =>
  JSON.parse(result.content,) as Record<string, unknown>;

function fixture(name: string, handler: string,): { tool: ToolDefinition; owner: ToolOwner & { directory: string } } {
  const tmp = join(process.cwd(), ".tmp",);
  mkdirSync(tmp, { recursive: true, },);
  const dir = mkdtempSync(join(tmp, "plugin-quota-",),);
  dirs.push(dir,);
  writeFileSync(
    join(dir, "plugin.ts",),
    [
      "export const plugin = {",
      `  name: "${name}",`,
      '  version: "1.0.0",',
      '  description: "quota fixture",',
      "  tools: [{",
      `    name: "${name}",`,
      '    description: "fixture tool",',
      "    parameters: {},",
      handler,
      "  }],",
      "};",
    ].join("\n",),
  );

  return {
    tool: { name, description: "fixture tool", parameters: {}, handler: () => ({ content: "host", }), },
    owner: { origin: "community", directory: dir, declaredToolIds: [name,], },
  };
}

/** Warnings carrying only identifiers (tool/plugin/reason/limit), never bodies. */
const auditWarnings = (reason: string,): WarnRecord[] =>
  warnings.filter((w,) =>
    typeof w.meta?.reason === "string" && w.meta.reason === reason &&
    Object.keys(w.meta,).sort().join(",",) === "limit,plugin,reason,tool"
  );

beforeEach(() => {
  warnings.length = 0;
  try {
    priorLogger = getLogger();
  } catch {
    priorLogger = null;
  }

  const recorder: Logger = {
    trace: () => {},
    fatal: () => {},
    info: () => {},
    debug: () => {},
    error: () => {},
    warn: (message: string | Record<string, unknown>, meta?: Record<string, unknown>,) => {
      warnings.push({ message: typeof message === "string" ? message : "", meta, },);
    },
    child: () => recorder,
    addTransport: () => {},
    setBindings: () => {},
    setLevel: () => {},
    flush: async () => {},
  };

  setGlobalLogger(recorder,);
},);

afterEach(() => {
  setSandboxQuotas({},);
  setGlobalLogger((priorLogger ?? null) as unknown as Logger,);
  for (const dir of dirs.splice(0,)) rmSync(dir, { recursive: true, force: true, },);
},);

// Integration tests exercise real subprocess kill/timeout behavior; fake timers cannot control a child process.
describe("sandbox-runner (P2.3 quotas and kill policy)", () => {
  test("defaults are bounded and invalid overrides fall back", () => {
    expect(getSandboxQuotas(),).toEqual(DEFAULT_SANDBOX_QUOTAS,);
    setSandboxQuotas({
      maxStdoutBytes: 0,
      maxStderrBytes: Number.POSITIVE_INFINITY,
      maxRpcCalls: 2,
      maxTimeoutMs: 100,
    },);

    expect(getSandboxQuotas(),).toEqual({ ...DEFAULT_SANDBOX_QUOTAS, maxRpcCalls: 2, maxTimeoutMs: 100, },);
  });

  test("oversized stdout kills subprocess and returns isError with audit", async () => {
    const { tool, owner, } = fixture(
      "quota-stdout",
      ["    handler: () => ({ content: 'x'.repeat(8192) }),",].join("\n",),
    );

    const result = await runSandboxedTool({
      tool,
      owner,
      params: {},
      ctx: ctx(),
      timeoutMs: 5_000,
      quotas: { maxStdoutBytes: 512, },
    },);

    expect(result.isError,).toBe(true,);
    expect(String(body(result,).error,),).toContain("sandbox stdout exceeded 512 bytes",);
    const audit = auditWarnings("stdout_limit",);
    expect(audit,).toHaveLength(1,);
    expect(audit[0]?.meta ?? {},).toEqual({
      tool: "quota-stdout",
      plugin: owner.directory.split("/",).pop(),
      reason: "stdout_limit",
      limit: 512,
    },);
  });

  test("oversized stderr kills subprocess and returns isError with audit", async () => {
    const { tool, owner, } = fixture(
      "quota-stderr",
      [
        "    handler: () => {",
        "      process.stderr.write('e'.repeat(4096));",
        "      return { content: 'finished-despite-stderr' };",
        "    },",
      ].join("\n",),
    );

    const result = await runSandboxedTool({
      tool,
      owner,
      params: {},
      ctx: ctx(),
      timeoutMs: 5_000,
      quotas: { maxStderrBytes: 256, },
    },);

    expect(result.isError,).toBe(true,);
    expect(String(body(result,).error,),).toContain("sandbox stderr exceeded 256 bytes",);
    expect(auditWarnings("stderr_limit",),).toHaveLength(1,);
  });

  test("concurrency cap rejects excess calls and releases permits on finish", async () => {
    // Real delay in the child keeps the permit held long enough to test saturation.
    const { tool, owner, } = fixture(
      "quota-concurrency",
      [
        "    handler: async () => {",
        "      await new Promise((r) => setTimeout(r, 180));",
        "      return { content: 'ok' };",
        "    },",
      ].join("\n",),
    );

    const quotas: Partial<typeof DEFAULT_SANDBOX_QUOTAS> = { maxConcurrentCalls: 1, };
    const first = runSandboxedTool({ tool, owner, params: {}, ctx: ctx(), timeoutMs: 5_000, quotas, },);
    const excess = await runSandboxedTool({ tool, owner, params: {}, ctx: ctx(), timeoutMs: 5_000, quotas, },);

    expect(excess.isError,).toBe(true,);
    expect(String(body(excess,).error,),).toContain("sandbox concurrency limit reached (1)",);
    expect(auditWarnings("concurrency_limit",),).toHaveLength(1,);

    const firstResult = await first;
    expect(firstResult.isError,).toBeUndefined();
    const afterFinish = await runSandboxedTool({ tool, owner, params: {}, ctx: ctx(), timeoutMs: 5_000, quotas, },);
    expect(afterFinish.isError,).toBeUndefined();
    expect(afterFinish.content,).toBe("ok",);
  });

  test("timeout emits identifier-only audit and releases permit", async () => {
    const { tool, owner, } = fixture("quota-timeout", ["    handler: () => { for (;;) {} },",].join("\n",),);

    const quotas = { maxConcurrentCalls: 1, };
    const result = await runSandboxedTool({ tool, owner, params: {}, ctx: ctx(), timeoutMs: 120, quotas, },);

    expect(result.isError,).toBe(true,);
    expect(String(body(result,).error,),).toContain("timed out after 120ms",);
    const audit = auditWarnings("timeout",);
    expect(audit,).toHaveLength(1,);
    expect(audit[0]?.meta ?? {},).toEqual({
      tool: "quota-timeout",
      plugin: owner.directory.split("/",).pop(),
      reason: "timeout",
      limit: 120,
    },);

    // Permit released on timeout: a follow-up call is admitted rather than saturated.
    const { tool: okTool, owner: okOwner, } = fixture(
      "quota-after-timeout",
      ["    handler: () => ({ content: 'ok' }),",].join("\n",),
    );

    const after = await runSandboxedTool({
      tool: okTool,
      owner: okOwner,
      params: {},
      ctx: ctx(),
      timeoutMs: 5_000,
      quotas,
    },);

    expect(after.isError,).toBeUndefined();
  });

  test("timeout is clamped to maxTimeoutMs and bounded for non-finite values", async () => {
    const { tool, owner, } = fixture("quota-clamp", ["    handler: () => { for (;;) {} },",].join("\n",),);

    const result = await runSandboxedTool({
      tool,
      owner,
      params: {},
      ctx: ctx(),
      timeoutMs: Number.POSITIVE_INFINITY,
      quotas: { maxTimeoutMs: 100, },
    },);

    expect(result.isError,).toBe(true,);
    expect(String(body(result,).error,),).toContain("timed out after 100ms",);
    expect((auditWarnings("timeout",)[0]?.meta ?? {}).limit,).toBe(100,);
  });

  test("RPC call cap kills subprocess and emits audit", async () => {
    const { tool, owner, } = fixture(
      "quota-rpc",
      [
        "    handler: async (_params, ctx) => {",
        "      for (let i = 0; i < 6; i++) await ctx.capabilities.ping();",
        "      return { content: 'ok' };",
        "    },",
      ].join("\n",),
    );

    const result = await runSandboxedTool({
      tool,
      owner,
      params: {},
      ctx: ctx(),
      timeoutMs: 5_000,
      quotas: { maxRpcCalls: 2, },
    },);

    expect(result.isError,).toBe(true,);
    expect(String(body(result,).error,),).toContain("sandbox rpc call limit exceeded (2)",);
    expect(auditWarnings("rpc_call_limit",),).toHaveLength(1,);
  });
});

describe("resolveSandboxCallLimits", () => {
  test("merges the override over active process quotas and clamps the timeout", () => {
    setSandboxQuotas({ maxRpcCalls: 10, },);
    const { quotas, timeoutMs, } = resolveSandboxCallLimits({ maxTimeoutMs: 500, }, 10_000,);
    expect(quotas.maxRpcCalls,).toBe(10,);
    expect(quotas.maxTimeoutMs,).toBe(500,);
    expect(quotas.maxStdoutBytes,).toBe(DEFAULT_SANDBOX_QUOTAS.maxStdoutBytes,);
    expect(timeoutMs,).toBe(500,);
  });

  test("invalid overrides and non-finite or non-positive timeouts fall back to bounded defaults", () => {
    const { quotas, timeoutMs, } = resolveSandboxCallLimits({
      maxStdoutBytes: 0,
      maxStderrBytes: Number.POSITIVE_INFINITY,
    }, Number.NaN,);

    expect(quotas.maxStdoutBytes,).toBe(DEFAULT_SANDBOX_QUOTAS.maxStdoutBytes,);
    expect(quotas.maxStderrBytes,).toBe(DEFAULT_SANDBOX_QUOTAS.maxStderrBytes,);
    expect(timeoutMs,).toBe(DEFAULT_SANDBOX_QUOTAS.maxTimeoutMs,);

    const clamped = resolveSandboxCallLimits({ maxTimeoutMs: 250, }, 0,);
    expect(clamped.timeoutMs,).toBe(250,);
  });
});
