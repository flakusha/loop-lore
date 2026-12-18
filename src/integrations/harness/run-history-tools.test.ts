// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Own-run history read tests (TASK-harness-read-scope-for-agent-history,
 * own-run-by-id slice): bounded own row read by id, foreign actor/chat
 * refused as not-found, unbound context refused, fields bounded.
 * Resource contract: ONE in-memory migrated DB per test.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { MessageRole, } from "../../db/enums";
import type { HarnessRunRecord, } from "../../harness/types";
import type { ToolExecutionContext, } from "../../plugins/types";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { jsonStringifyOr, } from "../../utils";
import { getOwnHarnessRun, MAX_RUN_LOG_TAIL_LINES, } from "./run-history-db";
import {
  HARNESS_RUN_LOG_TAIL,
  HARNESS_RUN_READ,
  HARNESS_RUN_TRANSCRIPT,
  harnessRunLogTailTool,
  harnessRunReadTool,
  harnessRunTranscriptTool,
  MAX_HARNESS_RUN_FIELD_CHARS,
  MAX_HARNESS_RUN_TEXT_CHARS,
  MAX_RUN_LOG_TAIL_CHARS,
} from "./run-history-tools";
import { recordHarnessCall, recordHarnessRunAndCall, } from "./run-log-db";
import { MAX_RUN_TRANSCRIPT_ROWS, } from "./run-transcript-db";

const scope = { actorId: "actor-a", chatId: "chat-a", };

function makeRecord(overrides: Partial<HarnessRunRecord> = {},): HarnessRunRecord {
  return {
    runId: "run-1",
    ts: "2026-12-12T00:00:00.000Z",
    runMs: 42,
    task: "chat",
    taskType: "chat",
    model: "test/model",
    tools: ["ctx_read",],
    toolCount: 1,
    pattern: "",
    patternDetail: "",
    result: "ok",
    error: null,
    toolingGap: null,
    costUsd: 0.01,
    tokensIn: 10,
    tokensOut: 20,
    branch: "dev",
    pid: 123,
    gitSha: "abc123",
    msg: "end_turn",
    turnId: "turn-1",
    profile: "p1",
    tier: "good",
    acpSessionId: "sess-1",
    instanceId: "inst-1",
    worktreeRef: null,
    ...overrides,
  };
}

describe("harnessRunReadTool (own-run history read)", () => {
  let fixture: TestDb;

  function toolCtx(actorId: string, chatId: string,): ToolExecutionContext {
    return { db: fixture.db, actorId, chatId, };
  }

  beforeEach(async () => {
    fixture = await createTestDb();
    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({ error: "boom\nwith  spaces", task: "x".repeat(MAX_HARNESS_RUN_TEXT_CHARS + 100,), },),
      { chatId: scope.chatId, actorId: scope.actorId, },
    );

    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({ runId: "run-foreign-actor", },),
      { chatId: scope.chatId, actorId: "actor-b", },
    );

    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({ runId: "run-foreign-chat", },),
      { chatId: "chat-b", actorId: scope.actorId, },
    );
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  it("reads a bounded own row by id", async () => {
    const result = await harnessRunReadTool.handler(
      { id: "run-1", },
      toolCtx(scope.actorId, scope.chatId,),
    );

    expect(result.isError,).not.toBe(true,);
    expect(harnessRunReadTool.name,).toBe(HARNESS_RUN_READ,);
    const parsed = JSON.parse(result.content,) as Record<string, unknown>;
    expect(parsed.id,).toBe("run-1",);
    expect(parsed.status,).toBe("ok",);
    expect(parsed.model,).toBe("test/model",);
    expect(parsed.profile,).toBe("p1",);
    expect(parsed.tokensIn,).toBe(10,);
    expect(parsed.toolCount,).toBe(1,);
    // Free-text fields are single-line and capped; no tools payload leaks.
    expect(parsed.error,).toBe("boom with spaces",);
    expect((parsed.task as string).length,).toBe(MAX_HARNESS_RUN_TEXT_CHARS,);
    expect(parsed,).not.toHaveProperty("tools",);
  });

  it("caps short identifier fields at MAX_HARNESS_RUN_FIELD_CHARS", async () => {
    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({ runId: "run-long", model: "m".repeat(MAX_HARNESS_RUN_FIELD_CHARS + 50,), },),
      { chatId: scope.chatId, actorId: scope.actorId, },
    );

    const result = await harnessRunReadTool.handler(
      { id: "run-long", },
      toolCtx(scope.actorId, scope.chatId,),
    );

    expect(result.isError,).not.toBe(true,);
    const parsed = JSON.parse(result.content,) as Record<string, unknown>;
    expect(parsed.model,).toBe("m".repeat(MAX_HARNESS_RUN_FIELD_CHARS,),);
  });

  it("refuses foreign actor/chat and unknown ids as not found, scope smuggling is inert", async () => {
    for (
      const [id, ctx,] of [
        ["run-foreign-actor", toolCtx(scope.actorId, scope.chatId,),],
        ["run-foreign-chat", toolCtx(scope.actorId, scope.chatId,),],
        ["run-1", toolCtx("actor-b", scope.chatId,),],
        ["run-1", toolCtx(scope.actorId, "chat-b",),],
        ["run-missing", toolCtx(scope.actorId, scope.chatId,),],
      ] as const
    ) {
      const result = await harnessRunReadTool.handler({ id, }, ctx,);
      expect(result.isError,).toBe(true,);
      expect(result.content,).toContain("run_not_found",);
      expect(result.content,).not.toContain("test/model",);
    }

    const smuggled = await harnessRunReadTool.handler(
      { id: "run-1", actorId: "actor-b", chatId: "chat-b", },
      toolCtx(scope.actorId, scope.chatId,),
    );

    expect(smuggled.isError,).not.toBe(true,);
  });

  it("refuses without execution context or id", async () => {
    const unboundResult = await harnessRunReadTool.handler({ id: "run-1", },);
    expect(unboundResult.isError,).toBe(true,);
    expect(unboundResult.content,).toContain("run_read_unbound",);

    const noId = await harnessRunReadTool.handler(
      { id: "  ", },
      toolCtx(scope.actorId, scope.chatId,),
    );

    expect(noId.isError,).toBe(true,);
    expect(noId.content,).toContain("run_id_required",);
  });

  it("getOwnHarnessRun scopes in SQL and never throws on a miss", async () => {
    const own = await getOwnHarnessRun(fixture.db, scope, "run-1",);
    expect(own?.status,).toBe("ok",);

    const foreign = await getOwnHarnessRun(
      fixture.db,
      { actorId: scope.actorId, chatId: "chat-b", },
      "run-1",
    );

    expect(foreign,).toBeNull();
  });
});

describe("harnessRunTranscriptTool / harnessRunLogTailTool (bounded own-run reads)", () => {
  let fixture: TestDb;

  function toolCtx(actorId: string, chatId: string,): ToolExecutionContext {
    return { db: fixture.db, actorId, chatId, };
  }

  /** Insert one chat-visible transcript row carrying harness metadata. */
  async function insertTranscriptRow(overrides: {
    id: string;
    parentId?: string | null;
    plaintext?: string | null;
    toolCalls?: string | null;
    metadata?: string | null;
    createdAt?: string;
  },): Promise<void> {
    await fixture.db.insertInto("messages",).values({
      id: overrides.id,
      chat_id: scope.chatId,
      actor_id: scope.actorId,
      parent_id: overrides.parentId ?? null,
      role: MessageRole.Assistant,
      content: "ciphertext",
      content_plaintext: overrides.plaintext === undefined ? "hello" : overrides.plaintext,
      tool_calls: overrides.toolCalls ?? null,
      metadata: overrides.metadata === undefined
        ? jsonStringifyOr({ acp_session_id: "sess-1", harness: "acp", },)
        : overrides.metadata,
      ...(overrides.createdAt ? { created_at: overrides.createdAt, } : {}),
    },).execute();
  }

  /** Seed the user/actor/chat rows the messages foreign keys require. */
  async function seedChatScope(): Promise<void> {
    await fixture.db.insertInto("users",).values({ id: "user-a", username: "user-a", display_name: "User A", },)
      .execute();

    await fixture.db.insertInto("actors",).values({ id: scope.actorId, display_name: "Actor A", user_id: "user-a", },)
      .execute();

    await fixture.db.insertInto("chats",).values({ id: scope.chatId, name: "Chat A", created_by: "user-a", },)
      .execute();
  }

  beforeEach(async () => {
    fixture = await createTestDb();
    await seedChatScope();
    await recordHarnessRunAndCall(fixture.db, makeRecord(), { chatId: scope.chatId, actorId: scope.actorId, },);
    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({ runId: "run-foreign", },),
      { chatId: scope.chatId, actorId: "actor-b", },
    );
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  it("peeks structure-only transcript rows and never the stored text", async () => {
    const parentId = "msg-parent";
    await insertTranscriptRow({
      id: parentId,
      toolCalls: jsonStringifyOr([{
        id: "call-1",
        type: "function",
        function: { name: "ctx_read", arguments: '{"secret":"leak"}', },
      },],),
    },);

    await insertTranscriptRow({
      id: "msg-child",
      parentId,
      plaintext: "tool output text",
      metadata: jsonStringifyOr({ tool_call_id: "call-1", tool_name: "ctx_read", tool_error: true, },),
    },);

    const result = await harnessRunTranscriptTool.handler(
      { id: "run-1", },
      toolCtx(scope.actorId, scope.chatId,),
    );

    expect(result.isError,).not.toBe(true,);
    expect(harnessRunTranscriptTool.name,).toBe(HARNESS_RUN_TRANSCRIPT,);
    const parsed = JSON.parse(result.content,) as {
      acpSessionId: string;
      truncated: boolean;
      rows: {
        id: string;
        chars: number;
        toolNames: string[];
        toolResults: { count: number; chars: number; errors: number; names: string[] };
      }[];
    };

    expect(parsed.acpSessionId,).toBe("sess-1",);
    const row = parsed.rows.find((entry,) => entry.id === parentId);
    expect(row?.toolNames,).toEqual(["ctx_read",],);
    expect(row?.chars,).toBe("hello".length,);
    expect(row?.toolResults,).toEqual({
      count: 1,
      chars: "tool output text".length,
      errors: 1,
      names: ["ctx_read",],
    },);

    // Only structure survives: neither the assistant arguments nor tool output.
    expect(result.content,).not.toContain("leak",);
    expect(result.content,).not.toContain("tool output text",);
  });

  it("enforces the transcript row cap, newest first", async () => {
    for (let index = 0; index <= MAX_RUN_TRANSCRIPT_ROWS; index += 1) {
      const suffix = String(index,).padStart(2, "0",);
      await insertTranscriptRow({ id: `msg-${suffix}`, createdAt: `2026-12-12 00:00:${suffix}`, },);
    }

    const result = await harnessRunTranscriptTool.handler(
      { id: "run-1", },
      toolCtx(scope.actorId, scope.chatId,),
    );

    const parsed = JSON.parse(result.content,) as { truncated: boolean; rows: { id: string }[] };
    expect(parsed.rows.length,).toBe(MAX_RUN_TRANSCRIPT_ROWS,);
    expect(parsed.truncated,).toBe(true,);
    expect(parsed.rows[0]?.id,).toBe(`msg-${String(MAX_RUN_TRANSCRIPT_ROWS,).padStart(2, "0",)}`,);
  });

  it("returns an empty bounded peek when the run has no ACP session", async () => {
    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({ runId: "run-no-session", acpSessionId: null, },),
      { chatId: scope.chatId, actorId: scope.actorId, },
    );

    const result = await harnessRunTranscriptTool.handler(
      { id: "run-no-session", },
      toolCtx(scope.actorId, scope.chatId,),
    );

    expect(result.isError,).not.toBe(true,);
    const parsed = JSON.parse(result.content,) as { acpSessionId: string | null; rows: unknown[] };
    expect(parsed.acpSessionId,).toBeNull();
    expect(parsed.rows,).toEqual([],);
  });

  it("tails bounded exec-log lines scoped to the own run", async () => {
    for (let index = 0; index < MAX_RUN_LOG_TAIL_LINES + 5; index += 1) {
      await recordHarnessCall(
        fixture.db,
        makeRecord({ turnId: `turn-${index}`, },),
        { chatId: scope.chatId, actorId: scope.actorId, },
      );
    }

    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({ runId: "run-solo", },),
      { chatId: scope.chatId, actorId: scope.actorId, },
    );

    await recordHarnessCall(
      fixture.db,
      makeRecord({ runId: "run-solo", turnId: "turn-foreign", },),
      { chatId: scope.chatId, actorId: "actor-b", },
    );

    const result = await harnessRunLogTailTool.handler(
      { id: "run-1", },
      toolCtx(scope.actorId, scope.chatId,),
    );

    expect(result.isError,).not.toBe(true,);
    expect(harnessRunLogTailTool.name,).toBe(HARNESS_RUN_LOG_TAIL,);
    const parsed = JSON.parse(result.content,) as { lines: { turnId: string }[]; truncated: boolean };
    expect(parsed.lines.length,).toBe(MAX_RUN_LOG_TAIL_LINES,);
    expect(parsed.truncated,).toBe(true,);

    const solo = await harnessRunLogTailTool.handler(
      { id: "run-solo", },
      toolCtx(scope.actorId, scope.chatId,),
    );

    const soloParsed = JSON.parse(solo.content,) as { lines: { turnId: string }[] };
    expect(soloParsed.lines.map((line,) => line.turnId),).toEqual(["turn-1",],);
  });

  it("enforces the exec-log tail char budget", async () => {
    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({ runId: "run-budget", },),
      { chatId: scope.chatId, actorId: scope.actorId, },
    );

    for (let index = 0; index < MAX_RUN_LOG_TAIL_LINES; index += 1) {
      await recordHarnessCall(
        fixture.db,
        makeRecord({ runId: "run-budget", error: "e".repeat(MAX_HARNESS_RUN_TEXT_CHARS,), },),
        { chatId: scope.chatId, actorId: scope.actorId, },
      );
    }

    const result = await harnessRunLogTailTool.handler(
      { id: "run-budget", },
      toolCtx(scope.actorId, scope.chatId,),
    );

    const parsed = JSON.parse(result.content,) as { lines: unknown[]; truncated: boolean };
    expect(parsed.lines.length,).toBeLessThan(MAX_RUN_LOG_TAIL_LINES,);
    expect(parsed.lines.length,).toBeGreaterThan(0,);
    expect(parsed.truncated,).toBe(true,);
    expect(MAX_RUN_LOG_TAIL_CHARS,).toBeLessThan(MAX_RUN_LOG_TAIL_LINES * MAX_HARNESS_RUN_TEXT_CHARS,);
  });

  it("cannot distinguish a foreign or unknown run id from not found", async () => {
    for (const tool of [harnessRunTranscriptTool, harnessRunLogTailTool,]) {
      const foreign = await tool.handler({ id: "run-foreign", }, toolCtx(scope.actorId, scope.chatId,),);
      const unknown = await tool.handler({ id: "run-missing", }, toolCtx(scope.actorId, scope.chatId,),);
      const wrongActor = await tool.handler({ id: "run-1", }, toolCtx("actor-b", scope.chatId,),);
      expect(foreign.isError,).toBe(true,);
      expect(foreign.content,).toBe(unknown.content,);
      expect(foreign.content,).toBe(wrongActor.content,);
      expect(foreign.content,).toContain("run_not_found",);
    }
  });

  it("refuses unbound contexts and blank ids", async () => {
    for (
      const [tool, code,] of [
        [harnessRunTranscriptTool, "run_transcript_unbound",],
        [harnessRunLogTailTool, "run_log_unbound",],
      ] as const
    ) {
      const unboundResult = await tool.handler({ id: "run-1", },);
      expect(unboundResult.isError,).toBe(true,);
      expect(unboundResult.content,).toContain(code,);

      const noId = await tool.handler({ id: "  ", }, toolCtx(scope.actorId, scope.chatId,),);
      expect(noId.isError,).toBe(true,);
      expect(noId.content,).toContain("run_id_required",);
    }
  });
});
