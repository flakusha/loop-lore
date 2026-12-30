// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the P2.2 sandbox RPC schema/dispatcher.
 * No subprocess, no DB, no ports.
 */

import { describe, expect, test, } from "bun:test";
import {
  asSandboxRpcCall,
  asSandboxRpcResponse,
  dispatchSandboxRpc,
  isSandboxRpcOp,
  SANDBOX_RPC_ALLOWED_OPS,
  SANDBOX_RPC_VERSION,
} from "./sandbox-rpc";

describe("sandbox-rpc (P2.2 schema)", () => {
  test("allowlist is narrow and explicit", () => {
    expect(SANDBOX_RPC_ALLOWED_OPS,).toEqual(["log", "ping",],);
    expect(isSandboxRpcOp("log",),).toBe(true,);
    expect(isSandboxRpcOp("ping",),).toBe(true,);
    expect(isSandboxRpcOp("db",),).toBe(false,);
    expect(isSandboxRpcOp("fs",),).toBe(false,);
    expect(isSandboxRpcOp("env",),).toBe(false,);
    expect(isSandboxRpcOp("readFile",),).toBe(false,);
    expect(isSandboxRpcOp("",),).toBe(false,);
  });

  test("parses valid rpc call and rejects malformed", () => {
    expect(asSandboxRpcCall({ v: 1, type: "rpc", id: "1", op: "log", args: { level: "info", message: "hi", }, },),)
      .toEqual({ v: 1, type: "rpc", id: "1", op: "log", args: { level: "info", message: "hi", }, },);

    expect(asSandboxRpcCall({ v: 1, type: "rpc", id: "1", op: "db", args: {}, },)?.op,).toBe("db",); // parse allows unknown op; dispatcher denies
    expect(asSandboxRpcCall({ v: 2, type: "rpc", id: "1", op: "log", args: {}, },),).toBeUndefined();
    expect(asSandboxRpcCall({ v: 1, type: "rpc_result", id: "1", op: "log", args: {}, },),).toBeUndefined();
    expect(asSandboxRpcCall({ v: 1, type: "rpc", id: "", op: "log", args: {}, },),).toBeUndefined();
    expect(asSandboxRpcCall(null,),).toBeUndefined();
  });

  test("parses valid rpc response", () => {
    expect(asSandboxRpcResponse({ v: 1, type: "rpc_result", id: "1", ok: true, value: { pong: true, }, },),).toEqual({
      v: 1,
      type: "rpc_result",
      id: "1",
      ok: true,
      value: { pong: true, },
    },);

    expect(asSandboxRpcResponse({ v: 1, type: "rpc_result", id: "1", ok: false, error: "nope", },),).toEqual({
      v: 1,
      type: "rpc_result",
      id: "1",
      ok: false,
      error: "nope",
    },);

    expect(asSandboxRpcResponse({ v: 1, type: "rpc", id: "1", op: "log", args: {}, },),).toBeUndefined();
  });

  test("dispatcher denies unknown op with structured error", async () => {
    const res = await dispatchSandboxRpc({
      v: SANDBOX_RPC_VERSION,
      type: "rpc",
      id: "x",
      op: "db.query",
      args: { sql: "select 1", },
    }, { pluginName: "p", toolName: "t", },);

    expect(res,).toEqual({ v: 1, type: "rpc_result", id: "x", ok: false, error: "denied rpc op: db.query", },);
  });

  test("dispatcher allows ping", async () => {
    const res = await dispatchSandboxRpc({ v: SANDBOX_RPC_VERSION, type: "rpc", id: "p1", op: "ping", args: {}, }, {
      pluginName: "p",
      toolName: "t",
    },);

    expect(res,).toEqual({ v: 1, type: "rpc_result", id: "p1", ok: true, value: { pong: true, }, },);
  });

  test("dispatcher validates log args and accepts valid log", async () => {
    const bad = await dispatchSandboxRpc({
      v: SANDBOX_RPC_VERSION,
      type: "rpc",
      id: "l1",
      op: "log",
      args: { level: "info", },
    }, { pluginName: "p", toolName: "t", },);

    expect(bad,).toEqual({ v: 1, type: "rpc_result", id: "l1", ok: false, error: "invalid log args", },);

    const badLevel = await dispatchSandboxRpc({
      v: SANDBOX_RPC_VERSION,
      type: "rpc",
      id: "l2",
      op: "log",
      args: { level: "fatal", message: "x", },
    }, { pluginName: "p", toolName: "t", },);

    expect(badLevel.ok,).toBe(false,);

    const ok = await dispatchSandboxRpc({
      v: SANDBOX_RPC_VERSION,
      type: "rpc",
      id: "l3",
      op: "log",
      args: { level: "info", message: "hello", meta: { a: 1, }, },
    }, { pluginName: "p", toolName: "t", },);

    expect(ok,).toEqual({ v: 1, type: "rpc_result", id: "l3", ok: true, value: { logged: true, }, },);
  });

  test("dispatcher denies env/fs/network-shaped ops", async () => {
    for (const op of ["env", "readEnv", "fs.readFile", "fetch", "network", "db",]) {
      const res = await dispatchSandboxRpc({ v: SANDBOX_RPC_VERSION, type: "rpc", id: op, op, args: {}, }, {
        pluginName: "p",
        toolName: "t",
      },);

      expect(res.ok,).toBe(false,);
      expect((res as { error: string }).error,).toContain("denied rpc op:",);
    }
  });
});
