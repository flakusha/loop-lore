// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Own-run history read tests (TASK-harness-read-scope-for-agent-history,
 * own-run-by-id slice): bounded own row read by id, foreign actor/chat
 * refused as not-found, unbound context refused, fields bounded.
 * Resource contract: ONE in-memory migrated DB per test.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { HarnessRunRecord, } from "../../harness/types";
import type { ToolExecutionContext, } from "../../plugins/types";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  HARNESS_RUN_READ,
  harnessRunReadTool,
  MAX_HARNESS_RUN_FIELD_CHARS,
  MAX_HARNESS_RUN_TEXT_CHARS,
} from "./run-history-tools";
import { getOwnHarnessRun, recordHarnessRunAndCall, } from "./run-log-db";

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
