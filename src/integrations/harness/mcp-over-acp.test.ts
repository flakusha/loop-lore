// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * MCP-over-ACP wire behavior: allowlist, unknown tool, redacted handler text,
 * missing identity and malformed params. Uses the REAL facade registry and
 * runFacadeOp over an in-memory database — no SDK and no second catalog.
 */
import { afterAll, beforeAll, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { defaultPolicy, } from "../../api-governance/rate-limiting/policies";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { principalKind, } from "../../middleware/principal-kind";
import { createRequestContext, } from "../../middleware/types";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { createFacadeRegistry, type FacadeRegistry, } from "../loop-lore-facade/registry";
import {
  type FacadeContext,
  facadeContextFromRequestContext,
  type FacadeOp,
} from "../loop-lore-facade/types";
import { JsonRpcRequestError, } from "./jsonrpc-process";
import { isMcpAcpMethod, McpOverAcpBridge, } from "./mcp-over-acp";

const USER = "mcp-acp-user";
const SECRET = "SECRET_PROVIDER_PATH=/home/someone/key.pem";

let fixture: TestDb;
let db: Kysely<DB>;
const config = {} as Config;

beforeAll(async () => {
  fixture = await createTestDb();
  db = fixture.db;
},);

afterAll(async () => {
  await db.destroy();
},);

/** Facade context for one authenticated user (null simulates no identity). */
function context(userId: string | null = USER,): FacadeContext {
  const rc = createRequestContext({
    userId,
    userRole: userId === null ? null : "user",
    sessionId: null,
    principalKind: principalKind("user",),
  },);

  return facadeContextFromRequestContext({ ...rc, requestId: "req-mcp-acp", }, db, config,);
}

/** A registry with one succeeding and one failing op. */
function registry(): FacadeRegistry {
  const result = createFacadeRegistry();
  const send: FacadeOp = {
    name: "chat.send",
    domain: "chat",
    summary: "send",
    description: "send a chat message",
    scope: "chat-write",
    ratePolicy: defaultPolicy,
    handler: async (_ctx, body,) => ({
      ok: true,
      status: 200,
      json: { echoed: (body as { content?: unknown })?.content ?? null, },
    }),
  };

  const fail: FacadeOp = {
    name: "generation.fail",
    domain: "generation",
    summary: "fail",
    description: "fail deliberately",
    scope: "read",
    ratePolicy: defaultPolicy,
    handler: async () => ({
      ok: false,
      status: 500,
      json: { error: "facade_op_failed", message: SECRET, },
    }),
  };

  result.register(send,);
  result.register(fail,);
  return result;
}

/** Bridge under the current authenticated context. */
function bridge(contextFn: () => FacadeContext | null = () => context(),): McpOverAcpBridge {
  return new McpOverAcpBridge({ registry: registry(), context: contextFn, },);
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

test("mcp/ping is served and only allowlisted methods are reachable", async () => {
  expect(isMcpAcpMethod("mcp/ping",),).toBe(true,);
  expect(isMcpAcpMethod("tools/list",),).toBe(false,);
  expect(await bridge().handle("mcp/ping", undefined,),).toEqual({},);
  expect(await codeOf(bridge().handle("tools/list", undefined,),),).toBe(-32601,);
});

test("mcp/list_tools reads the facade registry's manifest", async () => {
  const result = await bridge().handle("mcp/list_tools", undefined,) as {
    tools: Array<{ name: string; inputSchema: unknown }>;
  };

  expect(result.tools.map((tool,) => tool.name),).toContain("chat.send",);
  expect(result.tools[0]?.inputSchema,).toEqual({ type: "object", additionalProperties: true, },);
});

test("mcp/call_tool runs the real facade op with the supplied ctx", async () => {
  const result = await bridge().handle("mcp/call_tool", {
    name: "chat.send",
    arguments: { content: "hello", },
  },) as { content: Array<{ type: string; text: string }>; structuredContent?: unknown };

  expect(result.content[0]?.text,).toContain("hello",);
  expect(result.structuredContent,).toEqual({ echoed: "hello", },);
});

test("unknown tool and missing identity are refused before any handler runs", async () => {
  expect(await codeOf(bridge().handle("mcp/call_tool", { name: "no.such.op", },),),).toBe(-32602,);
  const anonymous = bridge(() => null);
  expect(await codeOf(anonymous.handle("mcp/call_tool", { name: "chat.send", },),),).toBe(-32001,);
  expect(await codeOf(anonymous.handle("mcp/list_tools", undefined,),),).toBe(-32001,);
});

test("facade failure text is redacted from the wire result", async () => {
  const result = await bridge().handle("mcp/call_tool", { name: "generation.fail", },) as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };

  expect(result.isError,).toBe(true,);
  expect(result.content[0]?.text,).not.toContain(SECRET,);
  expect(result.content[0]?.text,).toContain("facade op refused (status 500)",);
});

test("malformed call params are refused with invalid params", async () => {
  const b = bridge();
  expect(await codeOf(b.handle("mcp/call_tool", undefined,),),).toBe(-32602,);
  expect(await codeOf(b.handle("mcp/call_tool", { name: "", },),),).toBe(-32602,);
  expect(
    await codeOf(b.handle("mcp/call_tool", {
      name: "chat.send",
      arguments: "x".repeat(70 * 1024,),
    },),),
  ).toBe(-32602,);
});
