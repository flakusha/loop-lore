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
import {
  insertActors,
  insertChats,
  insertGenerationAttempts,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { hasInFlightGeneration, } from "../cancellation-actions/inflight";
import { insertAttempt, } from "./persistence";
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
  const userId = await insertUsers(db, "test", "Test", { id: "user-1", },);
  const chatId = await insertChats(db, "Test Chat", userId, { id: "chat-1", },);
  const actorId = await insertActors(db, "AI", { id: "actor-1", },);
  await insertMessages(db, chatId, actorId, "assistant", "", { id: "msg-1", },);
}

/** Insert one generation_attempts row with the given id, key and status. */
async function seedAttempt(
  id: string,
  idempotencyKey: string,
  status: GenerationStatus,
): Promise<void> {
  await insertGenerationAttempts(db, "chat-1", "msg-1", "actor-1", idempotencyKey, "test-model", "test", {
    id,
    status,
    step_index: 0,
    total_steps: 1,
  },);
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

  describe("instance scoping", () => {
    /** Stamp `owner_slug` on a seeded attempt the way a claim-time writer would. */
    async function stampOwner(id: string, ownerSlug: string | null,): Promise<void> {
      await db.updateTable("generation_attempts",).set({ owner_slug: ownerSlug, },)
        .where("id", "=", id,).execute();
    }

    it("fails rows owned by the sweeping instance and ownerless rows", async () => {
      await seedParents();
      await seedAttempt("att-own", "key-own", GenerationStatus.Processing,);
      await seedAttempt("att-orphan", "key-orphan", GenerationStatus.Streaming,);
      await stampOwner("att-own", "instance-b",);

      const summary = await reconcileInterruptedAttempts(db, { instanceSlug: "instance-b", },);

      expect(summary.interrupted,).toBe(2,);
      expect((await selectAttempt("att-own",)).status,).toBe(GenerationStatus.Failed,);
      expect((await selectAttempt("att-orphan",)).status,).toBe(GenerationStatus.Failed,);
    });

    it("leaves a sibling instance's rows byte-identical", async () => {
      await seedParents();
      await seedAttempt("att-sibling", "key-sibling", GenerationStatus.Streaming,);
      await stampOwner("att-sibling", "instance-a",);
      const before = await selectAttempt("att-sibling",);

      const summary = await reconcileInterruptedAttempts(db, { instanceSlug: "instance-b", },);

      expect(summary.interrupted,).toBe(0,);
      expect(await selectAttempt("att-sibling",),).toEqual(before,);
    });

    it("with instanceSlug null sweeps ownerless rows only", async () => {
      await seedParents();
      await seedAttempt("att-orphan", "key-orphan", GenerationStatus.Processing,);
      await seedAttempt("att-sibling", "key-sibling", GenerationStatus.Streaming,);
      await stampOwner("att-sibling", "instance-a",);

      const summary = await reconcileInterruptedAttempts(db, { instanceSlug: null, },);

      expect(summary.interrupted,).toBe(1,);
      expect((await selectAttempt("att-orphan",)).status,).toBe(GenerationStatus.Failed,);
      expect((await selectAttempt("att-sibling",)).status,).toBe(GenerationStatus.Streaming,);
    });

    it("insertAttempt stamps the resolved instance slug on the row", async () => {
      await seedParents();
      const previous = { instance: process.env.LOOP_LORE_INSTANCE, };
      process.env.LOOP_LORE_INSTANCE = "instance-b";
      try {
        await insertAttempt(
          db,
          {
            chatId: "chat-1",
            parentMessageId: "msg-1",
            actorId: "actor-1",
            idempotencyKey: "key-stamped",
            modelId: "test-model",
            provider: "test",
            prompt: "hello",
          },
          "att-stamped",
          "signal-1",
        );
      } finally {
        if (previous.instance === undefined) {
          delete process.env.LOOP_LORE_INSTANCE;
        } else {
          process.env.LOOP_LORE_INSTANCE = previous.instance;
        }
      }

      expect((await selectAttempt("att-stamped",)).owner_slug,).toBe("instance-b",);
    });

    it("insertAttempt leaves owner_slug NULL when identity is unstable", async () => {
      await seedParents();
      const previous = { instance: process.env.LOOP_LORE_INSTANCE, port: process.env.PORT, };
      delete process.env.LOOP_LORE_INSTANCE;
      process.env.PORT = "0";
      try {
        await insertAttempt(
          db,
          {
            chatId: "chat-1",
            parentMessageId: "msg-1",
            actorId: "actor-1",
            idempotencyKey: "key-unstable",
            modelId: "test-model",
            provider: "test",
            prompt: "hello",
          },
          "att-unstable",
          "signal-1",
        );
      } finally {
        if (previous.instance === undefined) {
          delete process.env.LOOP_LORE_INSTANCE;
        } else {
          process.env.LOOP_LORE_INSTANCE = previous.instance;
        }

        if (previous.port === undefined) {
          delete process.env.PORT;
        } else {
          process.env.PORT = previous.port;
        }
      }

      expect((await selectAttempt("att-unstable",)).owner_slug,).toBeNull();
    });
  });
});
