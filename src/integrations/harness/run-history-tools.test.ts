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
import { ChatParticipantRole, } from "../../db/enums-core/actors";
import { registryEntryFor, schemaFor, } from "../../harness/tool-registry";
import type { HarnessRunRecord, } from "../../harness/types";
import type { ToolExecutionContext, } from "../../plugins/types";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { jsonStringifyOr, } from "../../utils";
import {
  getOwnHarnessRun,
  listOwnHarnessRuns,
  MAX_OWN_RUN_LIST_LIMIT,
  MAX_RUN_LOG_TAIL_LINES,
} from "./run-history-db";
import {
  HARNESS_RUN_LIST,
  HARNESS_RUN_LOG_TAIL,
  HARNESS_RUN_READ,
  HARNESS_RUN_TRANSCRIPT,
  harnessRunListTool,
  harnessRunLogTailTool,
  harnessRunReadTool,
  harnessRunTranscriptTool,
  MAX_HARNESS_RUN_FIELD_CHARS,
  MAX_HARNESS_RUN_TEXT_CHARS,
  MAX_RUN_LOG_TAIL_CHARS,
} from "./run-history-tools";
import { recordHarnessCall, recordHarnessRun, recordHarnessRunAndCall, } from "./run-log-db";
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

describe("harnessRunListTool (scoped own-run history list)", () => {
  let fixture: TestDb;

  function toolCtx(actorId: string, chatId: string,): ToolExecutionContext {
    return { db: fixture.db, actorId, chatId, };
  }

  function parsePage(content: string,) {
    return JSON.parse(content,) as {
      runs: Record<string, unknown>[];
      nextCursor: string | null;
      truncated: boolean;
    };
  }

  beforeEach(async () => {
    fixture = await createTestDb();
    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({ runId: "run-own", ts: "2026-12-12T00:00:00.000Z", },),
      scope,
    );

    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({ runId: "run-foreign-actor", ts: "2026-12-12T00:00:01.000Z", },),
      { chatId: scope.chatId, actorId: "actor-b", },
    );

    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({ runId: "run-foreign-chat", ts: "2026-12-12T00:00:02.000Z", },),
      { chatId: "chat-b", actorId: scope.actorId, },
    );
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  it("lists only the caller's own actor+chat rows", async () => {
    const result = await harnessRunListTool.handler(
      {},
      toolCtx(scope.actorId, scope.chatId,),
    );

    expect(result.isError,).not.toBe(true,);
    expect(harnessRunListTool.name,).toBe(HARNESS_RUN_LIST,);
    const parsed = parsePage(result.content,);
    expect(parsed.runs.map((run,) => run.id),).toEqual(["run-own",],);
    expect(parsed.nextCursor,).toBeNull();
    expect(parsed.truncated,).toBe(false,);
    expect(result.content,).not.toContain("run-foreign",);

    // Same actor on the sibling chat sees only that chat's row; same chat with
    // another actor sees only that actor's row; neither-actor-nor-chat sees nothing.
    const otherChat = parsePage(
      (await harnessRunListTool.handler({}, toolCtx(scope.actorId, "chat-b",),)).content,
    );

    expect(otherChat.runs.map((run,) => run.id),).toEqual(["run-foreign-chat",],);
    const otherActor = parsePage(
      (await harnessRunListTool.handler({}, toolCtx("actor-b", scope.chatId,),)).content,
    );

    expect(otherActor.runs.map((run,) => run.id),).toEqual(["run-foreign-actor",],);
    const none = parsePage(
      (await harnessRunListTool.handler({}, toolCtx("actor-b", "chat-b",),)).content,
    );

    expect(none.runs,).toEqual([],);
  });

  it("applies optional status and model filters inside the SQL scope", async () => {
    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({
        runId: "run-err",
        ts: "2026-12-12T00:00:03.000Z",
        result: "error",
        model: "test/model",
      },),
      scope,
    );

    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({
        runId: "run-other-model",
        ts: "2026-12-12T00:00:04.000Z",
        model: "other/model",
      },),
      scope,
    );

    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({
        runId: "run-foreign-match",
        ts: "2026-12-12T00:00:05.000Z",
        result: "error",
        model: "other/model",
      },),
      { chatId: scope.chatId, actorId: "actor-b", },
    );

    const byStatus = parsePage(
      (await harnessRunListTool.handler(
        { status: "error", },
        toolCtx(scope.actorId, scope.chatId,),
      )).content,
    );

    expect(byStatus.runs.map((run,) => run.id),).toEqual(["run-err",],);

    const byModel = parsePage(
      (await harnessRunListTool.handler(
        { model: "other/model", },
        toolCtx(scope.actorId, scope.chatId,),
      )).content,
    );

    expect(byModel.runs.map((run,) => run.id),).toEqual(["run-other-model",],);

    // The foreign row matches BOTH filters but must never surface.
    const combined = parsePage(
      (await harnessRunListTool.handler(
        { status: "error", model: "other/model", },
        toolCtx(scope.actorId, scope.chatId,),
      )).content,
    );

    expect(combined.runs,).toEqual([],);

    const blank = parsePage(
      (await harnessRunListTool.handler(
        { status: "   ", },
        toolCtx(scope.actorId, scope.chatId,),
      )).content,
    );

    expect(blank.runs.map((run,) => run.id),).toEqual([
      "run-other-model",
      "run-err",
      "run-own",
    ],);
  });

  it("paginates deterministically across equal timestamps without gaps or duplicates", async () => {
    for (let index = 1; index <= 5; index += 1) {
      const runId = `run-page-${index}`;
      await recordHarnessRunAndCall(
        fixture.db,
        makeRecord({ runId, ts: "2026-12-15T00:00:00.000Z", },),
        scope,
      );

      await fixture.db
        .updateTable("harness_runs",)
        .set({ created_at: "2026-12-15 00:00:00", },)
        .where("id", "=", runId,)
        .execute();
    }

    const seen: string[] = [];
    let cursor: string | undefined;
    let lastTruncated = true;
    let pages = 0;
    do {
      const result = await harnessRunListTool.handler(
        { limit: 2, ...(cursor ? { cursor, } : {}), },
        toolCtx(scope.actorId, scope.chatId,),
      );

      expect(result.isError,).not.toBe(true,);
      const parsed = parsePage(result.content,);
      expect(parsed.runs.length,).toBeLessThanOrEqual(2,);
      seen.push(...parsed.runs.map((run,) => run.id as string),);
      cursor = parsed.nextCursor ?? undefined;
      lastTruncated = parsed.truncated;
      pages += 1;
      expect(pages,).toBeLessThan(10,);
    } while (cursor);

    expect(seen,).toEqual([
      "run-page-5",
      "run-page-4",
      "run-page-3",
      "run-page-2",
      "run-page-1",
      "run-own",
    ],);

    expect(new Set(seen,).size,).toBe(seen.length,);
    expect(lastTruncated,).toBe(false,);
  });

  it("refuses a foreign-scope cursor from leaking cross-scope rows", async () => {
    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({ runId: "run-own-second", ts: "2026-12-12T00:00:03.000Z", },),
      scope,
    );

    const first = await harnessRunListTool.handler(
      { limit: 1, },
      toolCtx(scope.actorId, scope.chatId,),
    );

    const page = parsePage(first.content,);
    expect(page.nextCursor,).not.toBeNull();

    const foreign = parsePage(
      (await harnessRunListTool.handler(
        { limit: 50, cursor: page.nextCursor ?? undefined, },
        toolCtx("actor-b", scope.chatId,),
      )).content,
    );

    expect(foreign.runs.map((run,) => run.id),).toEqual(["run-foreign-actor",],);
  });

  it("refuses invalid cursors, invalid limits, invalid filters and unbound contexts", async () => {
    const validJsonWrongShape = Buffer.from(
      JSON.stringify({ startedAt: "2026-12-12T00:00:00.000Z", },),
      "utf8",
    ).toString("base64url",);

    for (const cursor of ["not-a-cursor", "   ", validJsonWrongShape,]) {
      const result = await harnessRunListTool.handler(
        { cursor, },
        toolCtx(scope.actorId, scope.chatId,),
      );

      expect(result.isError,).toBe(true,);
      expect(result.content,).toContain("run_list_cursor_invalid",);
    }

    for (const limit of [0, 1.5, MAX_OWN_RUN_LIST_LIMIT + 1,]) {
      const result = await harnessRunListTool.handler(
        { limit, },
        toolCtx(scope.actorId, scope.chatId,),
      );

      expect(result.isError,).toBe(true,);
      expect(result.content,).toContain("run_list_limit_invalid",);
    }

    const badFilter = await harnessRunListTool.handler(
      { status: 5, },
      toolCtx(scope.actorId, scope.chatId,),
    );

    expect(badFilter.isError,).toBe(true,);
    expect(badFilter.content,).toContain("run_list_filter_invalid",);

    const unboundResult = await harnessRunListTool.handler({},);
    expect(unboundResult.isError,).toBe(true,);
    expect(unboundResult.content,).toContain("run_list_unbound",);

    expect(await listOwnHarnessRuns(fixture.db, scope, { cursor: "bad", },),).toBeNull();
  });

  it("returns the same bounded fields as the by-id read and enforces the 50-row cap", async () => {
    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({
        runId: "run-long-list",
        ts: "2026-12-16T00:00:00.000Z",
        task: "t".repeat(MAX_HARNESS_RUN_TEXT_CHARS + 50,),
        error: "e\n".repeat(MAX_HARNESS_RUN_TEXT_CHARS,),
        model: "m".repeat(MAX_HARNESS_RUN_FIELD_CHARS + 50,),
      },),
      scope,
    );

    const readResult = await harnessRunReadTool.handler(
      { id: "run-long-list", },
      toolCtx(scope.actorId, scope.chatId,),
    );

    const listResult = await harnessRunListTool.handler(
      { limit: 1, },
      toolCtx(scope.actorId, scope.chatId,),
    );

    expect(listResult.isError,).not.toBe(true,);
    const listed = parsePage(listResult.content,).runs[0]!;
    const read = JSON.parse(readResult.content,) as Record<string, unknown>;
    expect(Object.keys(listed,).sort(),).toEqual(Object.keys(read,).sort(),);
    expect((listed.task as string).length,).toBe(MAX_HARNESS_RUN_TEXT_CHARS,);
    expect((listed.error as string).length,).toBe(MAX_HARNESS_RUN_TEXT_CHARS,);
    expect(listed.error,).not.toContain("\n",);
    expect((listed.model as string).length,).toBe(MAX_HARNESS_RUN_FIELD_CHARS,);
    expect(listed,).not.toHaveProperty("tools",);
    expect(listed,).not.toHaveProperty("acpSessionId",);

    for (let index = 0; index < MAX_OWN_RUN_LIST_LIMIT + 2; index += 1) {
      const suffix = String(index,).padStart(2, "0",);
      await recordHarnessRun(
        fixture.db,
        makeRecord({ runId: `run-cap-${suffix}`, ts: `2026-12-17T00:00:${suffix}.000Z`, },),
        scope,
      );
    }

    const cappedDb = await listOwnHarnessRuns(fixture.db, scope, { limit: 999, },);
    expect(cappedDb?.runs.length,).toBe(MAX_OWN_RUN_LIST_LIMIT,);
    expect(cappedDb?.truncated,).toBe(true,);
    expect(cappedDb?.nextCursor,).not.toBeNull();

    const cappedTool = parsePage(
      (await harnessRunListTool.handler(
        { limit: MAX_OWN_RUN_LIST_LIMIT, },
        toolCtx(scope.actorId, scope.chatId,),
      )).content,
    );

    expect(cappedTool.runs.length,).toBe(MAX_OWN_RUN_LIST_LIMIT,);
    expect(cappedTool.truncated,).toBe(true,);
    expect(cappedTool.runs.some((run,) => run.id === "run-foreign-actor"),).toBe(false,);
  });
});

describe("harness_run_list registry metadata", () => {
  it("registers as a read-only Member jobs tool with a bounded schema", () => {
    expect(harnessRunListTool.name,).toBe(HARNESS_RUN_LIST,);
    expect(registryEntryFor(HARNESS_RUN_LIST,),).toEqual({
      name: HARNESS_RUN_LIST,
      domain: "jobs",
      cost: "free",
      sideEffects: "none",
      minRole: ChatParticipantRole.Member,
      requiresExternalTools: false,
      discoveryOnly: false,
      vendor: null,
    },);

    const schema = schemaFor(HARNESS_RUN_LIST,);
    expect(schema?.name,).toBe(HARNESS_RUN_LIST,);
    const parameters = schema?.parameters as {
      additionalProperties: unknown;
      properties: Record<string, unknown>;
    };

    expect(Object.keys(parameters.properties,).sort(),).toEqual([
      "cursor",
      "limit",
      "model",
      "status",
    ],);

    expect(parameters.additionalProperties,).toBe(false,);
  });
});
