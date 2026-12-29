// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, } from "../../test-utils/insert-helpers";
import { claimNextQueuedTurn, deferQueuedTurn, insertQueuedTurns, nextQueuedAttemptAt, } from "./queue-store";

let fixture: TestDb;
let userId: string;
let actorId: string;
let chatId: string;
let n = 0;

beforeEach(async () => {
  const tag = `qsr${++n}`;
  userId = `u-${tag}`;
  actorId = `a-${tag}`;
  chatId = `c-${tag}`;
  fixture = await createTestDb();
  await fixture.db.insertInto("users",).values({
    id: userId,
    username: `u-${tag}`,
    display_name: "Q",
    role: "solo",
    status: "active",
    settings: "{}",
  },).execute();

  await insertActors(
    fixture.db,
    "A",
    {
      id: actorId,
      actor_type: "character",
      owner_id: userId,
      agent_type: "ai",
      settings: "{}",
      import_spec: "raw",
      data_source_format: "json",
      data_raw: null,
    } as never,
  );

  await fixture.db.insertInto("chats",).values(
    {
      id: chatId,
      name: "Harness Queue",
      type: "direct",
      mode: "direct",
      created_by: userId,
      max_turns: null,
    } as never,
  ).execute();
},);

afterEach(async () => {
  await destroyTestDb(fixture,);
},);

describe("queue-store rate-limit retry", () => {
  it("claim skips future next_attempt_at and claims when due", async () => {
    const now = "2026-01-01T00:00:00.000Z";
    await insertQueuedTurns(fixture.db, [{
      id: "t1",
      batchId: "b1",
      profile: "p1",
      prompt: "hi",
      chatId,
      actorId,
      requestedBy: userId,
      requestedRole: "admin",
      createdAt: now,
      nextAttemptAt: "2099-01-01T00:00:00.000Z",
    },],);

    const skipped = await claimNextQueuedTurn(fixture.db, { now, instanceSlug: "i1", },);
    expect(skipped,).toBeNull();
    expect(await nextQueuedAttemptAt(fixture.db, now,),).toBe("2099-01-01T00:00:00.000Z",);
    expect(await nextQueuedAttemptAt(fixture.db, "2099-01-02T00:00:00.000Z",),).toBeNull();

    const due = await claimNextQueuedTurn(fixture.db, { now: "2099-01-01T00:00:01.000Z", instanceSlug: "i1", },);
    expect(due?.id,).toBe("t1",);
    expect(due?.status,).toBe("running",);
    expect(due?.attempts,).toBe(1,);
    expect(due?.next_attempt_at,).toBeNull();
  });

  it("deferQueuedTurn clears owner/started and sets queued with next_attempt_at", async () => {
    const now = "2026-01-01T00:00:00.000Z";
    await insertQueuedTurns(fixture.db, [{
      id: "t2",
      batchId: "b1",
      profile: "p1",
      prompt: "hi",
      chatId,
      actorId,
      requestedBy: userId,
      requestedRole: "admin",
      createdAt: now,
    },],);

    const claimed = await claimNextQueuedTurn(fixture.db, { now, instanceSlug: "i1", },);
    expect(claimed?.status,).toBe("running",);

    const moved = await deferQueuedTurn(fixture.db, "t2", {
      nextAttemptAt: "2026-01-01T00:00:05.000Z",
      errorMessage: "rate-limited (rate_limited); retry at 2026-01-01T00:00:05.000Z: 429",
    },);

    expect(moved,).toBe(1,);

    const row = await fixture.db.selectFrom("harness_queue_turns",).selectAll().where("id", "=", "t2",)
      .executeTakeFirstOrThrow();

    expect(row.status,).toBe("queued",);
    expect(row.owner_slug,).toBeNull();
    expect(row.started_at,).toBeNull();
    expect(row.finished_at,).toBeNull();
    expect(row.next_attempt_at,).toBe("2026-01-01T00:00:05.000Z",);
    expect(row.error_code,).toBeNull();
    expect(row.error_message,).toContain("rate-limited",);
    expect(row.attempts,).toBe(1,);
  });
});
