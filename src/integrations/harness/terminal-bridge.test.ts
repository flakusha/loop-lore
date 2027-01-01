// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Terminal bridge wire behavior: every method, scope refusal, byte ceiling,
 * timeout/kill and malformed params. Each test owns a fresh in-repo temp
 * root and bridge; both are reaped in afterEach (also on failure).
 */
import { afterEach, expect, test, } from "bun:test";
import { mkdtempSync, rmSync, } from "node:fs";
import { join, } from "node:path";
import { appTmpRoot, } from "../../test-utils/tmp-root";
import { type FakeAcpServer, startFakeAcp, } from "./fake-acp-server";
import { JsonRpcRequestError, } from "./jsonrpc-process";
import { OpenCodeAcpAdapter, } from "./opencode";
import { isTerminalMethod, TerminalBridge, type TerminalBridgeOptions, } from "./terminal-bridge";

/** Roots and bridges opened by the current test. */
const roots: string[] = [];
const bridges: TerminalBridge[] = [];
const servers: FakeAcpServer[] = [];
const adapters: OpenCodeAcpAdapter[] = [];

afterEach(() => {
  while (adapters.length > 0) { adapters.pop()?.close(); }
  while (bridges.length > 0) { bridges.pop()?.close(); }
  while (servers.length > 0) { servers.pop()?.stop(); }
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) { rmSync(root, { recursive: true, force: true, },); }
  }
},);

/** Fresh bridge over its own scratch root. */
function make(options: Partial<TerminalBridgeOptions> = {},): TerminalBridge {
  const root = mkdtempSync(join(appTmpRoot("harness-terminal",), "ll-term-",),);
  roots.push(root,);
  const bridge = new TerminalBridge({ sandboxRoot: root, timeoutMs: 2000, ...options, },);
  bridges.push(bridge,);
  return bridge;
}

/** argv for a short bun child; never a shell string. */
function argv(body: string,): string[] {
  return [process.execPath, "-e", body,];
}

/** Spawn a command and return its terminal id. */
async function create(bridge: TerminalBridge, body: string,): Promise<string> {
  const result = await bridge.handle("terminal/create", { command: argv(body,), },) as { terminalId: string };
  return result.terminalId;
}

/** JSON-RPC error code of a rejected call, or undefined when it resolved. */
async function codeOf(promise: Promise<unknown>,): Promise<number | undefined> {
  try {
    await promise;
  } catch (error) {
    return error instanceof JsonRpcRequestError ? error.code : undefined;
  }

  return undefined;
}

test("terminal/output drains bounded bytes plus the exit status", async () => {
  const bridge = make({ maxOutputBytes: 8, },);
  expect(isTerminalMethod("terminal/output",),).toBe(true,);
  expect(isTerminalMethod("mcp/call_tool",),).toBe(false,);

  const id = await create(bridge, "process.stdout.write('x'.repeat(100))",);
  const exit = await bridge.handle("terminal/wait_for_exit", { terminalId: id, },) as {
    exitStatus: { exitCode: number | null };
  };

  expect(exit.exitStatus.exitCode,).toBe(0,);

  const output = await bridge.handle("terminal/output", { terminalId: id, },) as {
    output: string;
    truncated: boolean;
    exitStatus?: unknown;
  };

  expect(output.output.length,).toBe(8,);
  expect(output.truncated,).toBe(true,);
  expect(output.exitStatus,).toBeDefined();
});

test("terminal/wait_for_exit reports the child's exit code", async () => {
  const bridge = make();
  const id = await create(bridge, "process.exit(7)",);
  const result = await bridge.handle("terminal/wait_for_exit", { terminalId: id, },) as {
    exitStatus: { exitCode: number | null };
  };

  expect(result.exitStatus.exitCode,).toBe(7,);
});

test("terminal/kill terminates a live child", async () => {
  const bridge = make();
  const id = await create(bridge, "setInterval(() => {}, 1000)",);
  expect(await bridge.handle("terminal/kill", { terminalId: id, },),).toEqual({},);

  const result = await bridge.handle("terminal/wait_for_exit", { terminalId: id, },) as {
    exitStatus: { signal: string | null };
  };

  expect(result.exitStatus.signal,).toBe("killed",);
});

test("terminal/release detaches the id but close still reaps the child", async () => {
  const bridge = make();
  const id = await create(bridge, "setInterval(() => {}, 1000)",);
  expect(await bridge.handle("terminal/release", { terminalId: id, },),).toEqual({},);
  expect(await codeOf(bridge.handle("terminal/output", { terminalId: id, },),),).toBe(-32602,);

  bridge.close();
  expect(await codeOf(bridge.handle("terminal/wait_for_exit", { terminalId: id, },),),).toBe(-32602,);
});

test("terminal/create is refused when the profile mode disallows execution", async () => {
  const bridge = make({ allowCreate: () => false, },);
  expect(
    await codeOf(bridge.handle("terminal/create", { command: argv("process.exit(0)",), },),),
  ).toBe(-32000,);
});

test("terminal/create refuses a cwd outside the sandbox root", async () => {
  const bridge = make();
  expect(
    await codeOf(bridge.handle("terminal/create", {
      command: argv("process.exit(0)",),
      cwd: "/",
    },),),
  ).toBe(-32000,);

  expect(
    await codeOf(bridge.handle("terminal/create", {
      command: argv("process.exit(0)",),
      cwd: "../../..",
    },),),
  ).toBe(-32000,);
});

test("a terminal is killed when its lifetime expires", async () => {
  const bridge = make({ timeoutMs: 60, },);
  const id = await create(bridge, "setInterval(() => {}, 1000)",);
  const result = await bridge.handle("terminal/wait_for_exit", { terminalId: id, },) as {
    exitStatus: { signal: string | null };
  };

  expect(result.exitStatus.signal,).toBe("killed",);
});

test("argv arrays are required; ACP command+args form stays shell-free", async () => {
  const bridge = make();
  expect(await codeOf(bridge.handle("terminal/create", { command: "echo hi", },),),).toBe(-32602,);
  expect(await codeOf(bridge.handle("terminal/create", null,),),).toBe(-32602,);
  expect(await codeOf(bridge.handle("terminal/output", {},),),).toBe(-32602,);

  const result = await bridge.handle("terminal/create", {
    command: process.execPath,
    args: ["-e", "process.stdout.write('ok')",],
  },) as { terminalId: string };

  await bridge.handle("terminal/wait_for_exit", { terminalId: result.terminalId, },);
  const output = await bridge.handle("terminal/output", { terminalId: result.terminalId, },) as {
    output: string;
  };

  expect(output.output,).toBe("ok",);
});

test("generic ACP advertises terminal only when a sandbox root exists", async () => {
  const withRoot = startFakeAcp({ FAKE_LOG_PARAMS: "1", },);
  servers.push(withRoot,);
  const rooted = new OpenCodeAcpAdapter({
    command: withRoot.argv,
    requestTimeoutMs: 4000,
    sandboxRoot: process.cwd(),
  },);

  adapters.push(rooted,);
  await rooted.enumerateModels();

  const init = withRoot.readLog().find((entry,) => entry.event === "initialize");
  const caps = init !== undefined && init.event === "initialize"
    ? init.params as {
      clientCapabilities?: { terminal?: unknown; elicitation?: unknown };
    }
    : {};

  expect(caps.clientCapabilities?.terminal,).toBe(true,);
  expect(caps.clientCapabilities?.elicitation,).toBeDefined();

  const withoutRoot = startFakeAcp({ FAKE_LOG_PARAMS: "1", },);
  servers.push(withoutRoot,);
  const flat = new OpenCodeAcpAdapter({ command: withoutRoot.argv, requestTimeoutMs: 4000, },);
  adapters.push(flat,);
  await flat.enumerateModels();

  const bareInit = withoutRoot.readLog().find((entry,) => entry.event === "initialize");
  const bareCaps = bareInit !== undefined && bareInit.event === "initialize"
    ? bareInit.params as { clientCapabilities?: { terminal?: unknown } }
    : {};

  expect(bareCaps.clientCapabilities?.terminal,).toBeUndefined();
});

test("terminal/create is refused without spawning when the budget stops it", async () => {
  const counted: string[] = [];
  const bridge = make({
    countRequest: (tool,) => {
      counted.push(tool,);
      return "toolCalls: 1 tool calls used (ceiling 1)";
    },
  },);

  const refusal = await bridge.handle("terminal/create", { command: argv("process.exit(0)",), },)
    .catch((error: unknown,) => error);

  expect(refusal,).toBeInstanceOf(JsonRpcRequestError,);
  expect((refusal as JsonRpcRequestError).code,).toBe(-32000,);
  expect((refusal as JsonRpcRequestError).message,).toContain("budget_exceeded (terminal_create)",);
  expect(counted,).toEqual(["terminal_create",],);
});

test("every terminal method is a budget unit, not only create", async () => {
  const counted: string[] = [];
  const bridge = make({
    countRequest: (tool,) => {
      counted.push(tool,);
      return "toolCalls: 1 tool calls used (ceiling 1)";
    },
  },);

  await expect(bridge.handle("terminal/output", { terminalId: "missing", },),).rejects
    .toBeInstanceOf(JsonRpcRequestError,);

  expect(counted,).toEqual(["terminal_output",],);
});
