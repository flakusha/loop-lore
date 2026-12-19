// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { sql, } from "kysely";
import type { HarnessRunRecord, } from "../../harness/types";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { recordHarnessRunAndCall, } from "./run-log-db";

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
    flavor: "codex",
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

describe("recordHarnessRunAndCall", () => {
  it("inserts one run and one call row with exact join keys", async () => {
    await recordHarnessRunAndCall(fixture.db, makeRecord(), { chatId: "chat-1", actorId: "actor-1", },);

    const runs = await fixture.db.selectFrom("harness_runs",).selectAll().execute();
    const calls = await fixture.db.selectFrom("harness_calls",).selectAll().execute();

    expect(runs,).toHaveLength(1,);
    expect(calls,).toHaveLength(1,);
    expect(runs[0],).toMatchObject({
      id: "run-1",
      status: "ok",
      profile: "p1",
      flavor: "codex",
      acp_session_id: "sess-1",
      chat_id: "chat-1",
      actor_id: "actor-1",
      turn_id: "turn-1",
      model: "test/model",
    },);

    expect(calls[0],).toMatchObject({
      run_id: "run-1",
      status: "ok",
      profile: "p1",
      flavor: "codex",
      acp_session_id: "sess-1",
      chat_id: "chat-1",
      actor_id: "actor-1",
      turn_id: "turn-1",
      model: "test/model",
    },);

    expect(typeof calls[0]?.id,).toBe("string",);
    expect((calls[0]?.id ?? "").length,).toBeGreaterThan(0,);
  });

  it("leaves flavor NULL when the record does not carry one", async () => {
    const record = makeRecord({ runId: "run-legacy", },);
    delete record.flavor;
    await recordHarnessRunAndCall(fixture.db, record, { chatId: "chat-1", actorId: "actor-1", },);

    const runs = await fixture.db.selectFrom("harness_runs",).selectAll().execute();
    const calls = await fixture.db.selectFrom("harness_calls",).selectAll().execute();
    expect(runs[0]?.flavor,).toBeNull();
    expect(calls[0]?.flavor,).toBeNull();
  });

  it("inserts the run row for a failed turn", async () => {
    await recordHarnessRunAndCall(fixture.db, makeRecord({ result: "error", error: "boom", },), {
      chatId: "chat-2",
      actorId: "actor-2",
    },);

    const runs = await fixture.db.selectFrom("harness_runs",).selectAll().execute();
    const calls = await fixture.db.selectFrom("harness_calls",).selectAll().execute();
    expect(runs,).toHaveLength(1,);
    expect(calls,).toHaveLength(1,);
    expect(runs[0],).toMatchObject({ status: "error", error: "boom", chat_id: "chat-2", actor_id: "actor-2", },);
    expect(calls[0],).toMatchObject({ status: "error", error: "boom", run_id: "run-1", },);
  });

  it("swallows DB failures so the turn is never failed by logging", async () => {
    await sql`DROP TABLE harness_calls`.execute(fixture.db,);
    await sql`DROP TABLE harness_runs`.execute(fixture.db,);

    await expect(
      recordHarnessRunAndCall(fixture.db, makeRecord(), { chatId: "chat-1", actorId: "actor-1", },),
    ).resolves.toBeUndefined();
  });
});
