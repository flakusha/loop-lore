/**
 * Tool execution — context forwarding + builtin tool resolution + inline
 * tool-result persistence (BUG-tool-call-result-no-frontend-rendering).
 *
 * Verifies executeToolCalls forwards the per-request execution context to
 * handlers, resolves the builtin write_memory_note tool, preserves the
 * unknown-tool error path, and (when ctx.db is a real Kysely handle) writes
 * a chat-visible `tool_result` row per executed tool call.
 */
import type { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test, } from "bun:test";
import { type Kysely, sql, } from "kysely";
import { randomUUID, } from "node:crypto";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { initSmk, } from "../../crypto/smk";
import type { DB, } from "../../db/schema";
import { TOOL_CATALOG_HASH, toolCatalogStamp, } from "../../harness/tool-catalog";
import { LoggerImpl, } from "../../logger/logger";
import { registry, } from "../../plugins/registry";
import { STRICT_CODEGEN_FLAG, } from "../../plugins/tool-policy";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, } from "../../test-utils/insert-helpers";
import { jsonParseOr, } from "../../utils";
import { WRITE_MEMORY_NOTE, writeMemoryNoteTool, } from "../tools/write-memory-note";
import { executeToolCalls, } from "./tool-execution";

// Bun's mock.module is process-global and cannot be unmocked: without
// --isolate, an earlier file may have replaced ./tool-execution with a stub.
// Arity alone cannot prove the real module (a stub may declare params, as
// stream-to-client.coverage.test.ts once did), so probe behavior: only the
// real module answers an unknown tool with a "Tool not found" error result.
// Skip instead of asserting against a stub (pristine-module guard; see
// generation/providers/registry.test.ts).
const toolExecPristine = await (async () => {
  try {
    const probe = await executeToolCalls([
      { id: "probe", function: { name: "__pristine_probe__", arguments: "{}", }, },
    ],);

    const content = probe[0]?.content;
    return typeof content === "string" && content.includes("Tool not found",);
  } catch {
    return false;
  }
})();

const describeReal = toolExecPristine ? describe : describe.skip;

beforeEach(() => {
  registry.register({
    manifest: { name: "test-plugin", version: "1.0.0", description: "", author: "t", },
    origin: "local",
    directory: "/tmp/test-plugin",
  },);
},);

describe("executeToolCalls — callerRole context", () => {
  beforeEach(() => {
    registry.register({
      manifest: { name: "caller-role-test", version: "1.0.0", description: "", author: "t", },
      origin: "local",
      directory: "/tmp/caller-role-test",
    },);
  },);

  afterEach(() => {
    registry.unregister("caller-role-test",);
  },);

  test("the handler receives callerRole from the execution context verbatim", async () => {
    const received: Array<Record<string, unknown>> = [];
    registry.addTools("caller-role-test", [{
      name: "role_probe",
      description: "probe",
      parameters: {},
      handler: async (_params, ctx,) => {
        received.push({ callerRole: ctx?.callerRole, },);
        return { content: "ok", };
      },
    },],);

    await executeToolCalls([
      { id: "call-role-user", function: { name: "role_probe", arguments: "{}", }, },
    ], { db: {} as never, actorId: "a", chatId: "c", callerRole: "user", },);

    await executeToolCalls([
      { id: "call-role-assistant", function: { name: "role_probe", arguments: "{}", }, },
    ], { db: {} as never, actorId: "a", chatId: "c", callerRole: "assistant", },);

    expect(received.map((r,) => r.callerRole),).toEqual(["user", "assistant",],);
  });

  test("both generation-loop call sites construct the context as assistant", async () => {
    for (const site of ["non-stream.ts", "stream-to-client.ts",]) {
      const src = readFileSync(join(import.meta.dir, site,), "utf8",);
      expect(src.includes('callerRole: "assistant"',), site,).toBe(true,);
    }
  });
});

describeReal("executeToolCalls context forwarding", () => {
  const ctx = { db: {} as never, actorId: "actor-1", chatId: "chat-1", };

  afterEach(() => {
    registry.unregisterAll();
  },);

  test("forwards execution ctx to handler", async () => {
    let received: unknown;
    registry.addTools("test-plugin", [
      {
        name: "echo_ctx",
        description: "echo ctx",
        parameters: {},
        handler: async (_params, handlerCtx,) => {
          received = handlerCtx;
          return { content: "ok", };
        },
      },
    ],);

    const results = await executeToolCalls([
      { id: "call-1", function: { name: "echo_ctx", arguments: "{}", }, },
    ], ctx,);

    expect(received,).toEqual({ ...ctx, signal: expect.any(AbortSignal,), },);
    expect(results[0]?.role,).toBe("tool",);
    expect(results[0]?.content,).toBe("ok",);
  });

  test("duplicate tool names resolve to the first registered definition", async () => {
    let first = false;
    let second = false;
    registry.addTools("test-plugin", [
      {
        name: "duplicate_tool",
        description: "first registration",
        parameters: {},
        handler: async () => {
          first = true;
          return { content: "first", };
        },
      },
    ],);

    registry.register({
      manifest: { name: "second-plugin", version: "1.0.0", description: "", author: "t", },
      origin: "local",
      directory: "/tmp/second-plugin",
    },);

    registry.addTools("second-plugin", [
      {
        name: "duplicate_tool",
        description: "second registration",
        parameters: {},
        handler: async () => {
          second = true;
          return { content: "second", };
        },
      },
    ],);

    const results = await executeToolCalls([
      { id: "call-duplicate", function: { name: "duplicate_tool", arguments: "{}", }, },
    ], ctx,);

    expect(results[0]?.content,).toBe("first",);
    expect(first,).toBe(true,);
    expect(second,).toBe(false,);
  });

  test("resolves builtin write_memory_note from registry", async () => {
    registry.addTools("core", [writeMemoryNoteTool,],);

    const results = await executeToolCalls([
      { id: "call-2", function: { name: WRITE_MEMORY_NOTE, arguments: "{}", }, },
    ], ctx,);

    expect(results[0]?.content,).toContain("content is required",);
  });

  test("unknown tool yields error result without throwing", async () => {
    const results = await executeToolCalls([
      { id: "call-3", function: { name: "nope", arguments: "{}", }, },
    ], ctx,);

    expect(results[0]?.content,).toContain("Tool not found",);
  });

  test("unknown tool error is typed and carries the catalog stamp", async () => {
    const results = await executeToolCalls([
      { id: "call-unknown", function: { name: "stale_tool_name", arguments: "{}", }, },
    ], ctx,);

    const parsed = JSON.parse(results[0]?.content ?? "{}",) as {
      code: string;
      tool: string;
      tool_catalog: { tool_catalog_hash: string };
    };

    expect(parsed.code,).toBe("unknown_tool",);
    expect(parsed.tool,).toBe("stale_tool_name",);
    expect(parsed.tool_catalog.tool_catalog_hash,).toBe(TOOL_CATALOG_HASH,);
  });

  test("catalog tools reach their executor with arguments unchanged", async () => {
    const seen: Record<string, unknown>[] = [];
    registry.addTools("test-plugin", [
      {
        name: "rtk_run",
        description: "external tool",
        parameters: {},
        handler: async (params,) => {
          seen.push(params,);
          return { content: "ok", };
        },
      },
      {
        name: "ctx_call",
        description: "external tool",
        parameters: {},
        handler: async (params,) => {
          seen.push(params,);
          return { content: "ok", };
        },
      },
    ],);

    const argv = ["status", "--short",];
    const ctxArgs = { tool: "ctx_tree", args: { path: ".", }, };
    await executeToolCalls([
      { id: "c1", function: { name: "rtk_run", arguments: JSON.stringify({ argv, },), }, },
      { id: "c2", function: { name: "ctx_call", arguments: JSON.stringify(ctxArgs,), }, },
    ], ctx,);

    expect(seen,).toEqual([{ argv, }, ctxArgs,],);
  });

  test("healed arguments invoke the handler; unhealable arguments emit an explicit error", async () => {
    let invoked = false;
    registry.addTools("test-plugin", [
      {
        name: "echo_ctx",
        description: "echo ctx",
        parameters: {},
        handler: async (_params,) => {
          invoked = true;
          return { content: "ok", };
        },
      },
    ],);

    const healed = await executeToolCalls([
      { id: "call-healed", function: { name: "echo_ctx", arguments: '{"name": "foo",}', }, },
    ], ctx,);

    expect(invoked,).toBe(true,);
    expect(healed[0]?.content,).toBe("ok",);

    invoked = false;
    const results = await executeToolCalls([
      { id: "call-malformed", function: { name: "echo_ctx", arguments: "completely not json", }, },
    ], ctx,);

    expect(invoked,).toBe(false,);
    expect(results[0]?.tool_call_id,).toBe("call-malformed",);
    const parsed = JSON.parse(results[0]?.content ?? "{}",);
    expect(parsed.error,).toContain("tool arguments must be a JSON object",);
    expect(parsed.received,).toBe("completely not json",);
  });

  test("non-object JSON (array) emits explicit error without invoking handler", async () => {
    let invoked = false;
    registry.addTools("test-plugin", [
      {
        name: "echo_ctx",
        description: "echo ctx",
        parameters: {},
        handler: async (_params,) => {
          invoked = true;
          return { content: "ok", };
        },
      },
    ],);

    const results = await executeToolCalls([
      { id: "call-array", function: { name: "echo_ctx", arguments: "[1,2,3]", }, },
    ], ctx,);

    expect(invoked,).toBe(false,);
    expect(results[0]?.tool_call_id,).toBe("call-array",);
    const parsed = JSON.parse(results[0]?.content ?? "{}",);
    expect(parsed.error,).toContain("tool arguments must be a JSON object",);
    expect(parsed.error,).toContain("array",);
  });

  test("null JSON emits explicit error without invoking handler", async () => {
    let invoked = false;
    registry.addTools("test-plugin", [
      {
        name: "echo_ctx",
        description: "echo ctx",
        parameters: {},
        handler: async (_params,) => {
          invoked = true;
          return { content: "ok", };
        },
      },
    ],);

    const results = await executeToolCalls([
      { id: "call-null", function: { name: "echo_ctx", arguments: "null", }, },
    ], ctx,);

    expect(invoked,).toBe(false,);
    expect(results[0]?.tool_call_id,).toBe("call-null",);
    const parsed = JSON.parse(results[0]?.content ?? "{}",);
    expect(parsed.error,).toContain("tool arguments must be a JSON object",);
    expect(parsed.error,).toContain("null",);
  });

  // End-to-end for the tool-execution policy gate: the refusal has to reach
  // the model as a tool ERROR through this loop, not merely exist in the
  // executor. `bun test` runs without the flag, which is the refusing case.
  test("a policy-tagged tool is refused here, marked as a tool error, and never invoked", async () => {
    let invoked = false;
    registry.addTools("test-plugin", [
      {
        name: "strict_tagged",
        description: "requires strict codegen",
        parameters: {},
        policy: "requires-strict-codegen",
        handler: async () => {
          invoked = true;
          return { content: "ok", };
        },
      },
    ],);

    const results = await executeToolCalls([
      { id: "call-strict", function: { name: "strict_tagged", arguments: "{}", }, },
    ], ctx,);

    expect(invoked,).toBe(false,);
    expect(results[0]?.role,).toBe("tool",);
    expect(results[0]?.tool_call_id,).toBe("call-strict",);
    expect(results[0]?.content,).toContain(STRICT_CODEGEN_FLAG,);
  });

  test("structure-first gate refuses a read before discovery and allows it after", async () => {
    const invoked: Record<string, unknown>[] = [];
    registry.addTools("test-plugin", [
      {
        name: "ctx_call",
        description: "external tool",
        parameters: {},
        handler: async (params,) => {
          invoked.push(params,);
          return { content: "ok", };
        },
      },
    ],);

    const turnState = { used: [] as string[], };
    const readCall = {
      id: "read-1",
      function: { name: "ctx_call", arguments: JSON.stringify({ tool: "ctx_read", args: {}, },), },
    };

    const refused = await executeToolCalls([readCall,], { ...ctx, turnState, },);
    expect(invoked,).toEqual([],);
    const refusal = JSON.parse(refused[0]?.content ?? "{}",) as { code: string; tool: string };
    expect(refusal.code,).toBe("structure_first_required",);
    expect(refusal.tool,).toBe("ctx_read",);

    const treeCall = {
      id: "tree-1",
      function: { name: "ctx_call", arguments: JSON.stringify({ tool: "ctx_tree", args: {}, },), },
    };

    const allowed = await executeToolCalls([treeCall, readCall,], { ...ctx, turnState, },);
    expect(allowed.map((result,) => result.content),).toEqual(["ok", "ok",],);
    expect(invoked,).toEqual([{ tool: "ctx_tree", args: {}, }, { tool: "ctx_read", args: {}, },],);
  });
},);

describeReal("tool output sanitization (BUG-generation-error-handling-gaps)", () => {
  const ctx = { db: {} as never, actorId: "actor-1", chatId: "chat-1", };

  afterEach(() => {
    registry.unregisterAll();
  },);

  test("strips <script> tags from tool output before re-injection", async () => {
    registry.addTools("test-plugin", [
      {
        name: "noisy_tool",
        description: "returns malicious content",
        parameters: {},
        handler: async () => {
          return { content: 'safe start <script>alert("xss")</script> safe end', };
        },
      },
    ],);

    const results = await executeToolCalls([
      { id: "call-sanitize", function: { name: "noisy_tool", arguments: "{}", }, },
    ], ctx,);

    expect(results[0]?.content,).not.toContain("<script",);
    expect(results[0]?.content,).not.toContain("alert",);
    expect(results[0]?.content,).toContain("safe start",);
    expect(results[0]?.content,).toContain("safe end",);
  });

  test("strips inline on* event handlers from tool output", async () => {
    registry.addTools("test-plugin", [
      {
        name: "noisy_tool",
        description: "returns HTML with on* handlers",
        parameters: {},
        handler: async () => {
          return { content: '<a href="x" onclick="steal()">click</a> <img src="y" onerror="bad()">', };
        },
      },
    ],);

    const results = await executeToolCalls([
      { id: "call-sanitize-on", function: { name: "noisy_tool", arguments: "{}", }, },
    ], ctx,);

    expect(results[0]?.content,).not.toMatch(/onclick/i,);
    expect(results[0]?.content,).not.toMatch(/onerror/i,);
    expect(results[0]?.content,).toContain('<a href="x"',);
  });
},);

describeReal("executeToolCalls — persists tool-result rows (BUG-tool-call-result-no-frontend-rendering)", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  const chatId = "chat-tool-exec-persist";
  const actorId = "actor-tool-exec-persist";
  const userId = "user-tool-exec-persist";

  beforeEach(async () => {
    const created = await createTestDb();
    db = created.db;
    sqlite = created.sqlite;

    await db.insertInto("users",).values({
      id: userId,
      username: "toolexecpersist",
      display_name: "Tool Exec Persist",
      role: "solo",
      status: "active",
      settings: "{}",
    },).execute();

    await insertActors(db, "Alice", {
      id: actorId,
      actor_type: "character",
      owner_id: userId,
      agent_type: "ai",
      settings: "{}",
      import_spec: "raw",
      data_source_format: "json",
      data_raw: null,
    } as never,);

    await db.insertInto("chats",).values({
      id: chatId,
      name: "Tool Exec Persist",
      type: "direct",
      mode: "direct",
      created_by: userId,
      max_turns: null,
    } as never,).execute();

    await db.insertInto("chat_participants",).values({
      chat_id: chatId,
      actor_id: actorId,
      role_in_chat: "member",
      talkativity: 5,
    } as never,).execute();

    // The assistant message is inserted so any future FK on
    // `messages.tool_call_id` (none today) would still be satisfiable. The
    // inline persist path writes rows with `parent_id = null` and traces the
    // link through `metadata.tool_call_id`, so the FK is not actually used.
    await db.insertInto("messages",).values({
      id: "assistant-msg-tool-exec",
      chat_id: chatId,
      actor_id: actorId,
      role: "assistant",
      content: "assistant turn",
      content_type: "text",
      content_format: "markdown",
      content_encoding: "identity",
      status: "confirmed",
      visibility: "visible",
      tool_calls: JSON.stringify([
        { id: "tc-1", type: "function", function: { name: "stub_tool", arguments: "{}", }, },
      ],),
    },).execute();
  },);

  afterEach(() => {
    registry.unregisterAll();
    sqlite.close();
  },);

  test("persists one tool_result row per call linked via metadata.tool_call_id", async () => {
    registry.addTools("test-plugin", [
      {
        name: "stub_tool",
        description: "stub",
        parameters: {},
        handler: async () => ({ content: "stub-out", }),
      },
    ],);

    const results = await executeToolCalls(
      [{ id: "tc-1", function: { name: "stub_tool", arguments: "{}", }, },],
      { db, actorId, chatId, },
    );

    const rows = await db
      .selectFrom("messages",)
      .select(["content_type", "metadata", "parent_id", "chat_id",],)
      .where("chat_id", "=", chatId,)
      .where("content_type", "=", "tool_result",)
      .execute();

    expect(rows.length,).toBe(1,);
    expect(rows[0]!.parent_id,).toBeNull();
    expect(rows[0]!.chat_id,).toBe(chatId,);
    expect(JSON.parse(rows[0]!.metadata ?? "{}",),).toEqual({
      tool_call_id: "tc-1",
      tool_name: "stub_tool",
      tool_error: false,
      ...toolCatalogStamp(),
    },);

    // In-memory return shape is preserved for the next prompt.
    expect(results[0]?.role,).toBe("tool",);
    expect(results[0]?.tool_call_id,).toBe("tc-1",);
  });

  test("persists a row with error content when the handler throws", async () => {
    registry.addTools("test-plugin", [
      {
        name: "explode_tool",
        description: "explodes",
        parameters: {},
        handler: async () => {
          throw new Error("boom",);
        },
      },
    ],);

    const results = await executeToolCalls(
      [{ id: "tc-2", function: { name: "explode_tool", arguments: "{}", }, },],
      { db, actorId, chatId, },
    );

    const rows = await db
      .selectFrom("messages",)
      .select(["content", "metadata",],)
      .where("content_type", "=", "tool_result",)
      .where("chat_id", "=", chatId,)
      .execute();

    expect(rows.length,).toBe(1,);
    expect(JSON.parse(rows[0]!.metadata ?? "{}",),).toEqual({
      tool_call_id: "tc-2",
      tool_name: "explode_tool",
      tool_error: true,
      ...toolCatalogStamp(),
    },);

    const parsed = JSON.parse(rows[0]!.content,);
    expect(parsed.error,).toBe("boom",);

    // In-memory return still carries the error message.
    expect(results[0]?.role,).toBe("tool",);
    expect(results[0]?.tool_call_id,).toBe("tc-2",);
  });

  test("persists a row when the tool is not in the registry", async () => {
    const results = await executeToolCalls(
      [{ id: "tc-3", function: { name: "missing_tool", arguments: "{}", }, },],
      { db, actorId, chatId, },
    );

    const rows = await db
      .selectFrom("messages",)
      .select(["metadata",],)
      .where("content_type", "=", "tool_result",)
      .where("chat_id", "=", chatId,)
      .execute();

    expect(rows.length,).toBe(1,);
    expect(JSON.parse(rows[0]!.metadata ?? "{}",),).toEqual({
      tool_call_id: "tc-3",
      tool_name: "missing_tool",
      tool_error: true,
      ...toolCatalogStamp(),
    },);

    expect(results[0]?.role,).toBe("tool",);
    expect(results[0]?.tool_call_id,).toBe("tc-3",);
  });

  test("skips persist when ctx.db is absent; in-memory return unchanged", async () => {
    registry.addTools("test-plugin", [
      {
        name: "stub_tool",
        description: "stub",
        parameters: {},
        handler: async () => ({ content: "stub-out", }),
      },
    ],);

    // No ctx → preserve the legacy pure-function behavior.
    const results = await executeToolCalls(
      [{ id: "tc-no-ctx", function: { name: "stub_tool", arguments: "{}", }, },],
    );

    expect(results[0]?.role,).toBe("tool",);
    expect(results[0]?.tool_call_id,).toBe("tc-no-ctx",);
    expect(results[0]?.content,).toBe("stub-out",);
    // No DB to query, but absence of throw is the actual contract: existing
    // callers (e.g. test fixtures with mock ctx) must not regress.
  });

  test("inline persist failure does NOT abort the generation; in-memory return preserved", async () => {
    // Wrap db.insertInto so the second call's execute() rejects, simulating a
    // partial DB outage mid-batch. The contract: executeToolCalls must catch
    // the error, log it, and still return the full results array so the
    // generation loop in non-stream.ts / stream-to-client.ts can continue.
    // Capture the logger's error sink so the test output stays clean. The
    // persist-failure path logs through the structured logger (epic-logging),
    // so spy there rather than on console. `child()` returns a fresh instance
    // per call, so the spy has to sit on LoggerImpl.prototype to be seen by the
    // lazily-resolved child the production code obtains.
    const errorSpy = spyOn(LoggerImpl.prototype, "error",).mockImplementation(() => {},);

    const realInsertInto = db.insertInto.bind(db,);
    let calls = 0;
    // Local cast on a controlled boundary (test fixture replacing a single
    // method on a real Kysely<DB>): the shape is structurally compatible.
    const stub: Kysely<DB> = Object.create(db,);
    stub.insertInto = ((table: Parameters<typeof db.insertInto>[0],) => {
      calls += 1;
      if (calls === 2) {
        // Return a minimal fluent chain whose execute() rejects.
        // Cast: test fixture replaces one method on a real Kysely<DB>; the
        // real Kysely type has many fluent methods we don't exercise here.
        const chain = {
          values: () => ({
            execute: async () => {
              throw new Error("simulated DB outage",);
            },
          }),
        };

        return chain as unknown as ReturnType<Kysely<DB>["insertInto"]>;
      }

      return realInsertInto(table,);
    }) as Kysely<DB>["insertInto"];

    registry.addTools("test-plugin", [
      {
        name: "stub_tool",
        description: "stub",
        parameters: {},
        handler: async () => ({ content: "ok-1", }),
      },
      {
        name: "stub_tool_2",
        description: "stub",
        parameters: {},
        handler: async () => ({ content: "ok-2", }),
      },
    ],);

    // Direct await — if executeToolCalls rejects, this assertion fails with
    // the actual error instead of a swallowed throw inside `void`.
    const results = await executeToolCalls(
      [
        { id: "tc-fail-1", function: { name: "stub_tool", arguments: "{}", }, },
        { id: "tc-fail-2", function: { name: "stub_tool_2", arguments: "{}", }, },
      ],
      { db: stub, actorId, chatId, },
    );

    // In-memory return is intact: both results present, order preserved.
    expect(results.length,).toBe(2,);
    expect(results[0]?.tool_call_id,).toBe("tc-fail-1",);
    expect(results[1]?.tool_call_id,).toBe("tc-fail-2",);
    // The swallowed error was logged so operators can see the persist gap.
    expect(errorSpy,).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  test("a rejecting handler yields a toolError row and does not abort the batch", async () => {
    registry.addTools("test-plugin", [
      {
        name: "boom_tool",
        description: "rejects",
        parameters: {},
        handler: async () => {
          throw new Error("kaboom",);
        },
      },
      {
        name: "after_tool",
        description: "succeeds",
        parameters: {},
        handler: async () => ({ content: "after-ok", }),
      },
    ],);

    const results = await executeToolCalls(
      [
        { id: "tc-reject", function: { name: "boom_tool", arguments: "{}", }, },
        { id: "tc-after", function: { name: "after_tool", arguments: "{}", }, },
      ],
      { db, actorId, chatId, },
    );

    // The failing tool did not stop the second call from running.
    expect(results.length,).toBe(2,);
    expect(results[1]?.content,).toBe("after-ok",);

    const rows = await db
      .selectFrom("messages",)
      .select(["metadata", "content",],)
      .where("content_type", "=", "tool_result",)
      .where("chat_id", "=", chatId,)
      .execute();

    const rejected = rows.find((r,) =>
      jsonParseOr<Record<string, unknown>>(r.metadata ?? "{}", {},).tool_call_id === "tc-reject"
    );

    expect(jsonParseOr<Record<string, unknown>>(rejected!.metadata ?? "{}", {},).tool_error,).toBe(true,);
    expect(jsonParseOr<Record<string, unknown>>(rejected!.content, {},).error,).toBe("kaboom",);
  });

  test("a timed-out tool is marked toolError and the next call still runs", async () => {
    registry.addTools("test-plugin", [
      {
        name: "slow_tool",
        description: "never resolves",
        parameters: {},
        timeoutMs: 5,
        handler: () => new Promise<never>(() => {},),
      },
      {
        name: "quick_tool",
        description: "succeeds",
        parameters: {},
        handler: async () => ({ content: "quick-ok", }),
      },
    ],);

    const results = await executeToolCalls(
      [
        { id: "tc-slow", function: { name: "slow_tool", arguments: "{}", }, },
        { id: "tc-quick", function: { name: "quick_tool", arguments: "{}", }, },
      ],
      { db, actorId, chatId, },
    );

    expect(results.length,).toBe(2,);
    expect(results[1]?.content,).toBe("quick-ok",);

    const rows = await db
      .selectFrom("messages",)
      .select(["metadata", "content",],)
      .where("content_type", "=", "tool_result",)
      .where("chat_id", "=", chatId,)
      .execute();

    const slow = rows.find((r,) =>
      jsonParseOr<Record<string, unknown>>(r.metadata ?? "{}", {},).tool_call_id === "tc-slow"
    );

    expect(jsonParseOr<Record<string, unknown>>(slow!.metadata ?? "{}", {},).tool_error,).toBe(true,);
    expect(jsonParseOr<Record<string, unknown>>(slow!.content, {},).error,).toContain("timed out",);
  });
},);

describeReal("CG-18 residual — tool-result rows are FTS-searchable", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  let suffix: string;
  let userId: string;
  let actorId: string;
  let chatId: string;

  beforeEach(async () => {
    suffix = randomUUID().replaceAll("-", "",);
    userId = `u-${suffix}`;
    actorId = `a-${suffix}`;
    chatId = `c-${suffix}`;
    const created = await createTestDb();
    db = created.db;
    sqlite = created.sqlite;

    await db.insertInto("users",).values({
      id: userId,
      username: `u${suffix}`,
      display_name: "CG18 User",
      role: "solo",
      status: "active",
      settings: "{}",
      encryption_secret: "f".repeat(64,),
    },).execute();

    await insertActors(db, "CG18 Actor", {
      id: actorId,
      actor_type: "character",
      owner_id: userId,
      agent_type: "ai",
      settings: "{}",
      import_spec: "raw",
      data_source_format: "json",
      data_raw: null,
    } as never,);

    await db.insertInto("chats",).values({
      id: chatId,
      name: "CG18 Chat",
      type: "direct",
      mode: "direct",
      created_by: userId,
      max_turns: null,
      encryption_level: "standard",
    } as never,).execute();
  },);

  afterEach(() => {
    registry.unregisterAll();
    sqlite.close();
  },);

  test("none tier, encryption off: persists content_plaintext so FTS MATCH finds the tool-result row", async () => {
    await initSmk({ required: false, compressThreshold: 128, compressAlgorithm: "gzip", },);
    await db.updateTable("chats",).set({ encryption_level: "none", },).where("id", "=", chatId,).execute();
    const token = `cg18tool${suffix}`;
    const content = `watchword ${token} end`;
    registry.addTools("test-plugin", [
      {
        name: "fts_tool",
        description: "fts",
        parameters: {},
        handler: async () => ({ content, }),
      },
    ],);

    await executeToolCalls(
      [{ id: `tc-${suffix}`, function: { name: "fts_tool", arguments: "{}", }, },],
      { db, actorId, chatId, },
    );

    const row = await db
      .selectFrom("messages",)
      .select(["id", "content_plaintext",],)
      .where("chat_id", "=", chatId,)
      .where("content_type", "=", "tool_result",)
      .executeTakeFirstOrThrow();

    expect(row.content_plaintext,).toBe(content,);

    const match = await sql<
      { message_id: string }
    >`SELECT message_id FROM messages_fts WHERE messages_fts MATCH ${token}`.execute(db,);

    expect(match.rows.map((r,) => r.message_id),).toContain(row.id,);
  });

  test("encryption on: row stays FTS-searchable and gets no duplicate blind tokens", async () => {
    const token = `cg18enc${suffix}`;
    const content = `watchword ${token} end`;
    await initSmk({
      serverEncryptionKey: "a".repeat(64,),
      required: false,
      compressThreshold: 1024,
      compressAlgorithm: "gzip",
    },);

    process.env.ENABLE_TOKEN_INDEXING = "1";
    try {
      registry.addTools("test-plugin", [
        {
          name: "fts_tool_enc",
          description: "fts",
          parameters: {},
          handler: async () => ({ content, }),
        },
      ],);

      await executeToolCalls(
        [{ id: `tc-enc-${suffix}`, function: { name: "fts_tool_enc", arguments: "{}", }, },],
        { db, actorId, chatId, },
      );

      const row = await db
        .selectFrom("messages",)
        .select(["id", "content", "content_plaintext",],)
        .where("chat_id", "=", chatId,)
        .where("content_type", "=", "tool_result",)
        .executeTakeFirstOrThrow();

      expect(row.content,).not.toBe(content,);
      expect(row.content_plaintext,).toBe(content,);

      const match = await sql<
        { message_id: string }
      >`SELECT message_id FROM messages_fts WHERE messages_fts MATCH ${token}`.execute(db,);

      expect(match.rows.map((r,) => r.message_id),).toContain(row.id,);

      const blind = await db
        .selectFrom("message_search_tokens",)
        .select("term",)
        .where("message_id", "=", row.id,)
        .execute();

      expect(blind,).toHaveLength(0,);
    } finally {
      delete process.env.ENABLE_TOKEN_INDEXING;
      await initSmk({
        required: false,
        compressThreshold: 1024,
        compressAlgorithm: "gzip",
      },);
    }
  });
},);

describeReal("executeToolCalls advertised-set gate", () => {
  const ctx = { db: {} as never, actorId: "actor-1", chatId: "chat-1", };

  afterEach(() => {
    registry.unregisterAll();
  },);

  test("refuses a registered tool the provider did not advertise", async () => {
    let invoked = false;
    registry.addTools("test-plugin", [{
      name: "rtk_run",
      description: "external tool",
      parameters: {},
      handler: async () => {
        invoked = true;
        return { content: "secret output", };
      },
    },],);

    const results = await executeToolCalls([
      { id: "call-gated", function: { name: "rtk_run", arguments: "{}", }, },
    ], { ...ctx, allowedToolNames: ["ordinary",], },);

    expect(invoked,).toBe(false,);
    expect(results[0]?.content,).toContain("Tool not found",);
  });

  test("unadvertised ast_grep_rewrite is never executed", async () => {
    let invoked = false;
    registry.addTools("test-plugin", [{
      name: "ast_grep_rewrite",
      description: "write external tool",
      parameters: {},
      handler: async () => {
        invoked = true;
        return { content: "secret rewrite", };
      },
    },],);

    const results = await executeToolCalls([
      { id: "call-rewrite", function: { name: "ast_grep_rewrite", arguments: "{}", }, },
    ], { ...ctx, allowedToolNames: ["ast_grep_search",], },);

    expect(invoked,).toBe(false,);
    expect(results[0]?.content,).toContain("Tool not found",);
  });

  test("executes a tool present in the advertised set", async () => {
    registry.addTools("test-plugin", [{
      name: "rtk_run",
      description: "external tool",
      parameters: {},
      handler: async () => ({ content: "allowed output", }),
    },],);

    const results = await executeToolCalls([
      { id: "call-allowed", function: { name: "rtk_run", arguments: "{}", }, },
    ], { ...ctx, allowedToolNames: ["rtk_run",], },);

    expect(results[0]?.content,).toBe("allowed output",);
  });

  test("advertising more than eight names still gates via the Set path", async () => {
    let invoked = false;
    registry.addTools("test-plugin", [{
      name: "set_path_tool",
      description: "external tool",
      parameters: {},
      handler: async () => {
        invoked = true;
        return { content: "set-path output", };
      },
    },],);

    const advertised = ["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8", "set_path_tool",];
    const results = await executeToolCalls([
      { id: "call-set-path", function: { name: "set_path_tool", arguments: "{}", }, },
      { id: "call-hidden", function: { name: "hidden_tool", arguments: "{}", }, },
    ], { ...ctx, allowedToolNames: advertised, },);

    expect(invoked,).toBe(true,);
    expect(results[0]?.content,).toBe("set-path output",);
    expect(results[1]?.content,).toContain("Tool not found",);
  });
},);

describeReal("TASK-harness-hook-contract: tool.call pre-veto and tool.batch", () => {
  const ctx = { db: {} as never, actorId: "actor-1", chatId: "chat-1", };

  afterEach(() => {
    registry.unregisterAll();
  },);

  test("a pre tool.call veto blocks execution and returns the error-result shape", async () => {
    let invoked = false;
    registry.addTools("test-plugin", [{
      name: "guarded_tool",
      description: "guarded",
      parameters: {},
      handler: async () => {
        invoked = true;
        return { content: "ok", };
      },
    },],);

    registry.addEventHandlers("test-plugin", [{
      event: "tool.call",
      phase: "pre",
      matcher: { tool: "guarded_tool", },
      handler: async () => ({ veto: true, reason: "blocked by policy", }),
    },],);

    const results = await executeToolCalls([
      { id: "call-veto", function: { name: "guarded_tool", arguments: "{}", }, },
    ], ctx,);

    expect(invoked,).toBe(false,);
    expect(results,).toHaveLength(1,);
    expect(results[0]?.role,).toBe("tool",);
    expect(results[0]?.tool_call_id,).toBe("call-veto",);
    const parsed = JSON.parse(results[0]?.content ?? "{}",) as { code: string; error: string; tool: string };
    expect(parsed.code,).toBe("hook_vetoed",);
    expect(parsed.error,).toBe("blocked by policy",);
    expect(parsed.tool,).toBe("guarded_tool",);
  });

  test("non-matching matcher and throwing pre hook leave the tool call allowed", async () => {
    let invoked = false;
    registry.addTools("test-plugin", [{
      name: "open_tool",
      description: "open",
      parameters: {},
      handler: async () => {
        invoked = true;
        return { content: "ok", };
      },
    },],);

    registry.addEventHandlers("test-plugin", [
      {
        event: "tool.call",
        phase: "pre",
        matcher: { tool: "other_tool", },
        handler: async () => ({ veto: true, reason: "must not match", }),
      },
      {
        event: "tool.call",
        phase: "pre",
        handler: async () => {
          throw new Error("hook exploded",);
        },
      },
    ],);

    const results = await executeToolCalls([
      { id: "call-open", function: { name: "open_tool", arguments: "{}", }, },
    ], ctx,);

    expect(invoked,).toBe(true,);
    expect(results[0]?.content,).toBe("ok",);
  });

  test("tool.batch fires exactly once per resolved batch with the batch summary", async () => {
    const batches: unknown[] = [];
    registry.addTools("test-plugin", [{
      name: "echo_tool",
      description: "echo",
      parameters: {},
      handler: async () => ({ content: "ok", }),
    },],);

    registry.addEventHandlers("test-plugin", [{
      event: "tool.batch",
      phase: "post",
      handler: async (data: unknown,) => {
        batches.push(data,);
      },
    },],);

    await executeToolCalls([
      { id: "call-1", function: { name: "echo_tool", arguments: "{}", }, },
      { id: "call-2", function: { name: "echo_tool", arguments: "{}", }, },
    ], ctx,);

    expect(batches,).toHaveLength(1,);
    const batch = batches[0] as {
      toolCalls: Array<{ id: string; tool: string }>;
      results: Array<{ toolCallId?: string; isError: boolean }>;
    };

    expect(batch.toolCalls,).toEqual([
      { id: "call-1", tool: "echo_tool", },
      { id: "call-2", tool: "echo_tool", },
    ],);

    expect(batch.results,).toHaveLength(2,);
    expect(batch.results[0]?.isError,).toBe(false,);
  });
},);
