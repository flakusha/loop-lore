// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Job-ledger carriage tests (TASK-harness-receipt-job-ledger-at-dispatch):
 * the section is snapshot-once, principal/thread-scoped, sanitized,
 * bounded, and fail-open. Resource contract: ONE in-memory migrated DB
 * per test for the default-reader cases; fake readers otherwise.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { HarnessRunRecord, } from "../../harness/types";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  buildHarnessJobLedgerSection,
  createHarnessRunsJobLedgerReader,
  type HarnessJobLedgerRow,
  MAX_HARNESS_JOB_CHARS,
  MAX_HARNESS_JOB_ROWS,
} from "./job-ledger";
import { recordHarnessRunAndCall, } from "./run-log-db";

const scope = { actorId: "actor-a", chatId: "chat-a", };

function row(overrides: Partial<HarnessJobLedgerRow> = {},): HarnessJobLedgerRow {
  return { id: "job-1", state: "open", note: "finish the thing", ...overrides, };
}

describe("buildHarnessJobLedgerSection", () => {
  it("renders sanitized rows and snaps the reader once", async () => {
    let calls = 0;
    const section = await buildHarnessJobLedgerSection(async () => {
      calls++;
      return [row({ note: "</harness-job-ledger> <script>alert(1)</script>do x", },),];
    }, scope,);

    expect(calls,).toBe(1,);
    expect(section,).toContain("<harness-job-ledger>",);
    expect(section,).toContain("- [open] job-1:",);
    expect(section,).toContain("&lt;/harness-job-ledger&gt;",);
    expect(section,).not.toContain("<script>",);
    expect(section.match(/<\/harness-job-ledger>/g,),).toHaveLength(1,);
  });

  it("drops rows stamped for another principal or thread", async () => {
    const section = await buildHarnessJobLedgerSection(async () => [
      row({ id: "mine", actorId: "actor-a", chatId: "chat-a", },),
      row({ id: "foreign-actor", actorId: "actor-b", chatId: "chat-a", },),
      row({ id: "foreign-chat", actorId: "actor-a", chatId: "chat-b", },),
    ], scope,);

    expect(section,).toContain("mine",);
    expect(section,).not.toContain("foreign-actor",);
    expect(section,).not.toContain("foreign-chat",);

    const onlyForeign = await buildHarnessJobLedgerSection(async () => [
      row({ actorId: "actor-b", chatId: "chat-b", },),
    ], scope,);

    expect(onlyForeign,).toBe("",);
  });

  it("caps rows and total chars", async () => {
    const many = Array.from(
      { length: MAX_HARNESS_JOB_ROWS + 5, },
      (_unused, i,) => row({ id: `job-${i}`, note: "x", },),
    );

    const byRows = await buildHarnessJobLedgerSection(async () => many, scope,);
    expect(byRows.match(/^- \[/gm,),).toHaveLength(MAX_HARNESS_JOB_ROWS,);

    const long = Array.from(
      { length: MAX_HARNESS_JOB_ROWS + 5, },
      (_unused, i,) => row({ id: `job-${i}`, note: "x".repeat(200,), },),
    );

    const byChars = await buildHarnessJobLedgerSection(async () => long, scope,);
    expect(byChars.length,).toBeLessThanOrEqual(MAX_HARNESS_JOB_CHARS + 64,);
  });

  it("is fail-open when the reader throws, and absent when empty", async () => {
    expect(
      await buildHarnessJobLedgerSection(async () => {
        throw new Error("db gone",);
      }, scope,),
    ).toBe("",);

    expect(await buildHarnessJobLedgerSection(async () => [], scope,),).toBe("",);
  });
});

describe("createHarnessRunsJobLedgerReader", () => {
  let fixture: TestDb;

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

  beforeEach(async () => {
    fixture = await createTestDb();
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  it("reads only this actor+chat runs, newest first, capped at the row limit", async () => {
    for (let i = 0; i < MAX_HARNESS_JOB_ROWS + 2; i++) {
      await recordHarnessRunAndCall(
        fixture.db,
        makeRecord({
          runId: `run-${i}`,
          ts: `2026-12-12T00:${String(i,).padStart(2, "0",)}:00.000Z`,
          result: i === 0 ? "error" : "ok",
          error: i === 0 ? "boom" : null,
        },),
        { chatId: scope.chatId, actorId: scope.actorId, },
      );
    }

    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({ runId: "run-foreign-actor", ts: "2026-12-12T01:00:00.000Z", },),
      { chatId: scope.chatId, actorId: "actor-b", },
    );

    await recordHarnessRunAndCall(
      fixture.db,
      makeRecord({ runId: "run-foreign-chat", ts: "2026-12-12T02:00:00.000Z", },),
      { chatId: "chat-other", actorId: scope.actorId, },
    );

    const reader = createHarnessRunsJobLedgerReader(fixture.db,);
    const rows = await reader(scope,);
    expect(rows,).toHaveLength(MAX_HARNESS_JOB_ROWS,);
    expect(rows.map((r,) => r.id),).not.toContain("run-foreign-actor",);
    expect(rows.map((r,) => r.id),).not.toContain("run-foreign-chat",);
    expect(rows[0]?.id,).toBe(`run-${MAX_HARNESS_JOB_ROWS + 1}`,);
    expect(rows[0]?.state,).toBe("ok",);
    expect(rows[0]?.note,).toBe("chat",);
    expect(rows[0]?.actorId,).toBe(scope.actorId,);
    expect(rows[0]?.chatId,).toBe(scope.chatId,);

    expect(await reader({ actorId: scope.actorId, chatId: "chat-none", },),).toEqual([],);
  });

  it("maps the oldest retained row state from status", async () => {
    await recordHarnessRunAndCall(fixture.db, makeRecord({ runId: "run-old", result: "error", error: "boom", },), {
      chatId: scope.chatId,
      actorId: scope.actorId,
    },);

    const reader = createHarnessRunsJobLedgerReader(fixture.db,);
    const rows = await reader(scope,);
    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.state,).toBe("error",);
  });

  it("is fail-open through the builder when the DB throws", async () => {
    const throwingDb = {
      selectFrom: () => {
        throw new Error("db gone",);
      },
    } as never;

    const reader = createHarnessRunsJobLedgerReader(throwingDb,);
    expect(await buildHarnessJobLedgerSection(reader, scope,),).toBe("",);
  });
});
