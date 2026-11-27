// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for generation/cancellation-tracker/restart-reconcile.ts —
 * startup sweep of attempts orphaned by a process restart.
 *
 * Each test runs on its own in-memory SQLite DB via createTestDb() and
 * asserts observable behaviour: swept statuses, untouched terminal rows,
 * the injected clock reaching `completed_at` / `updated_at`, the returned
 * count, and the consumer-facing `hasInFlightGeneration` regression.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import { GenerationStatus, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { hasInFlightGeneration, } from "../cancellation-actions/inflight";
import {
  reconcileInterruptedAttempts,
  RESTART_INTERRUPTED_REASON,
} from "./restart-reconcile";

let fixture: TestDb;
let db: Kysely<DB>;

beforeEach(async () => {
  fixture = await createTestDb();
  db = fixture.db;
},);

afterEach(async () => {
  await destroyTestDb(fixture,);
},);

/** Seed the FK parent rows (users → chats → actors → messages). */
async function seedParents(): Promise<void> {
  await db.insertInto("users",).values({
    id: "user-1",
    username: "test",
    display_name: "Test",
    role: "user",
    status: "active",
    settings: "{}",
  },).execute();

  await db.insertInto("chats",).values({
    id: "chat-1",
    name: "Test Chat",
    type: "direct",
    mode: "direct",
    created_by: "user-1",
  },).execute();

  await db.insertInto("actors",).values({
    id: "actor-1",
    actor_type: "character",
    display_name: "AI",
    agent_type: "ai",
    settings: "{}",
    row_version: 0,
    import_spec: "{}",
  },).execute();

  await db.insertInto("messages",).values({
    id: "msg-1",
    chat_id: "chat-1",
    actor_id: "actor-1",
    role: "assistant",
    content: "",
    content_type: "text",
    content_format: "markdown",
    content_encoding: "identity",
    status: "confirmed",
    visibility: "visible",
  },).execute();
}

/** Insert one generation_attempts row with the given id, key and status. */
async function seedAttempt(
  id: string,
  idempotencyKey: string,
  status: GenerationStatus,
): Promise<void> {
  await db.insertInto("generation_attempts",).values({
    id,
    chat_id: "chat-1",
    parent_message_id: "msg-1",
    actor_id: "actor-1",
    idempotency_key: idempotencyKey,
    model_id: "test-model",
    provider: "test",
    status,
    step_index: 0,
    total_steps: 1,
  },).execute();
}

async function selectAttempt(id: string,): Promise<Record<string, unknown>> {
  return await db.selectFrom("generation_attempts",).selectAll().where("id", "=", id,).executeTakeFirstOrThrow();
}

describe("reconcileInterruptedAttempts", () => {
  it("fails all in-flight rows, touches no terminal row, and returns the count", async () => {
    await seedParents();
    const clockIso = "2026-11-27T00:00:00.000Z";
    const statuses = [
      GenerationStatus.Pending,
      GenerationStatus.Processing,
      GenerationStatus.Streaming,
      GenerationStatus.Completed,
      GenerationStatus.Failed,
      GenerationStatus.Cancelled,
    ] as const;

    for (const status of statuses) {
      await seedAttempt(`att-${status}`, `key-${status}`, status,);
    }

    // Terminal rows must survive byte-identical: snapshot them post-seed.
    const terminalIds = [
      `att-${GenerationStatus.Completed}`,
      `att-${GenerationStatus.Failed}`,
      `att-${GenerationStatus.Cancelled}`,
    ];

    const before: Record<string, Record<string, unknown>> = {};
    for (const id of terminalIds) {
      before[id] = await selectAttempt(id,);
    }

    const summary = await reconcileInterruptedAttempts(db, {
      now: () => new Date(clockIso,),
    },);

    expect(summary.interrupted,).toBe(3,);
    for (
      const status of [GenerationStatus.Pending, GenerationStatus.Processing, GenerationStatus.Streaming,] as const
    ) {
      const row = await selectAttempt(`att-${status}`,);
      expect(row.status,).toBe(GenerationStatus.Failed,);
      expect(row.error_message,).toBe(RESTART_INTERRUPTED_REASON,);
      expect(row.completed_at,).toBe(clockIso,);
      expect(row.updated_at,).toBe(clockIso,);
    }

    for (const [id, snapshot,] of Object.entries(before,)) {
      expect(await selectAttempt(id,),).toEqual(snapshot,);
    }
  });

  it("clears the consumer-visible in-flight state for the idempotency key", async () => {
    await seedParents();
    await seedAttempt("att-restart", "key-restart", GenerationStatus.Streaming,);
    expect(await hasInFlightGeneration(db, "key-restart",),).toBe(true,);

    await reconcileInterruptedAttempts(db,);

    expect(await hasInFlightGeneration(db, "key-restart",),).toBe(false,);
  });

  it("returns zero on an empty table without throwing", async () => {
    expect(await reconcileInterruptedAttempts(db,),).toEqual({ interrupted: 0, },);
  });

  it("is idempotent: a second run returns zero and changes nothing", async () => {
    await seedParents();
    await seedAttempt("att-idem", "key-idem", GenerationStatus.Processing,);
    await reconcileInterruptedAttempts(db, { now: () => new Date("2026-11-27T00:00:00.000Z",), },);
    const afterFirst = await selectAttempt("att-idem",);

    const summary = await reconcileInterruptedAttempts(db, { now: () => new Date("2026-11-27T00:00:00.000Z",), },);

    expect(summary.interrupted,).toBe(0,);
    expect(await selectAttempt("att-idem",),).toEqual(afterFirst,);
  });

  it("propagates storage failures", async () => {
    const failure = new Error("store down",);
    const brokenDb = {
      updateTable: () => {
        throw failure;
      },
    } as unknown as Kysely<DB>;

    await expect(reconcileInterruptedAttempts(brokenDb,),).rejects.toBe(failure,);
  });
});
