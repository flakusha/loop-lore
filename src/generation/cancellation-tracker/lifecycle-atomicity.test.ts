// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression tests for generation lifecycle atomicity (Dec-21 correctness
 * H2/H3/M5/M7):
 * - H2: concurrency cap re-checked synchronously at claim time —
 *   concurrent claims under a global cap of 1 produce exactly one winner.
 * - H3: terminal writes are DB CAS — a completion racing an already-
 *   terminal row updates 0 rows and does not fire events twice.
 * - M5: a completed idempotency key stays taken (any-status lookup).
 * - M7: attempt persistence failure is loud — start rejects and rolls
 *   back the in-memory registration instead of running untracked.
 *
 * Uses a real in-memory DB so the CAS is proven against SQLite, not a
 * mock chain.
 */
import { afterEach, beforeAll, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { GenerationStatus, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
// Namespace imports for the new symbols: on pre-fix code they are
// undefined at runtime (tests fail behaviorally) instead of failing
// module load, which would mask the H2/H3/M7 assertions.
import * as inflightActions from "../cancellation-actions/inflight";
import * as flowControl from "../flow-control";
import type { GenerationOptions, GenerationResult, } from "../types";
import {
  activeGenerations,
  chatToAttempt,
  completeGeneration,
  failGeneration,
  startGenerationTracking,
} from "./index";

createLogger({ level: "error", },);

let db: Kysely<DB>;

beforeAll(async () => {
  const created = await createTestDb();
  db = created.db;
  await db.insertInto("users",).values({
    id: "user-1",
    username: "test",
    display_name: "Test",
    role: "user",
    status: "active",
    settings: "{}",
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
},);

afterEach(() => {
  activeGenerations.clear();
  chatToAttempt.clear();
},);

/** Seed a chat + parent message pair FK-valid for generation_attempts. */
async function seedChatWithMessage(): Promise<{ chatId: string; parentMessageId: string }> {
  const chatId = `chat-${randomUUID()}`;
  const parentMessageId = `msg-${randomUUID()}`;
  await db.insertInto("chats",).values({
    id: chatId,
    name: "Test Chat",
    type: "direct",
    mode: "direct",
    created_by: "user-1",
  },).execute();

  await db.insertInto("messages",).values({
    id: parentMessageId,
    chat_id: chatId,
    actor_id: "actor-1",
    role: "user",
    content: "Hello",
    content_type: "text",
    content_format: "markdown",
    content_encoding: "identity",
    status: "confirmed",
    visibility: "visible",
  },).execute();

  return { chatId, parentMessageId, };
}

function makeOptions(chatId: string, parentMessageId: string, idempotencyKey: string,): GenerationOptions {
  return {
    chatId,
    parentMessageId,
    actorId: "actor-1",
    idempotencyKey,
    modelId: "m",
    provider: "p",
  } as GenerationOptions;
}

const RESULT: GenerationResult = {
  content: "done",
  tokenUsage: { promptTokens: 10, completionTokens: 20, totalTokens: 30, },
  generationTimeMs: 5,
  cancelled: false,
};

describe("H2 — claim-time concurrency re-check", () => {
  it("concurrent claims under a global cap of 1 produce exactly one winner", async () => {
    const a = await seedChatWithMessage();
    const b = await seedChatWithMessage();
    const limits = { ...flowControl.LIMITS_DEFAULTS, maxConcurrentGlobal: 1, };

    const results = await Promise.allSettled([
      startGenerationTracking({
        options: makeOptions(a.chatId, a.parentMessageId, `race-a-${randomUUID()}`,),
        db,
        limits,
        userId: "user-1",
      },),
      startGenerationTracking({
        options: makeOptions(b.chatId, b.parentMessageId, `race-b-${randomUUID()}`,),
        db,
        limits,
        userId: "user-1",
      },),
    ],);

    const fulfilled = results.filter((r,) => r.status === "fulfilled");
    const rejected = results.filter((r,) => r.status === "rejected");
    expect(fulfilled.length,).toBe(1,);
    expect(rejected.length,).toBe(1,);
    expect((rejected[0] as PromiseRejectedResult).reason,).toBeInstanceOf(flowControl.ConcurrencyLimitError,);
    expect(activeGenerations.size,).toBe(1,);
  });
});

describe("M7 — tracking persistence failures are loud", () => {
  it("insert failure rejects start and leaves no in-memory registration", async () => {
    const { chatId, } = await seedChatWithMessage();
    const key = `orphan-${randomUUID()}`;

    await expect(
      startGenerationTracking({
        options: makeOptions(chatId, "msg-nonexistent", key,),
        db,
      },),
    ).rejects.toThrow();

    expect(activeGenerations.size,).toBe(0,);
    expect(chatToAttempt.has(chatId,),).toBe(false,);
    expect(await inflightActions.hasGenerationWithIdempotencyKey(db, key,),).toBe(false,);
  });
});

describe("H3 — terminal writes are DB CAS", () => {
  it("completeGeneration against an already-terminal row fires no event and writes nothing", async () => {
    const { chatId, parentMessageId, } = await seedChatWithMessage();
    let completes = 0;
    const { attemptId, } = await startGenerationTracking({
      options: makeOptions(chatId, parentMessageId, `cas-complete-${randomUUID()}`,),
      db,
      events: {
        onComplete: () => {
          completes += 1;
        },
      },
    },);

    // Another writer terminalizes the row first (e.g. the cancel path).
    await db
      .updateTable("generation_attempts",)
      .set({ status: GenerationStatus.Completed, generation_time_ms: 999, },)
      .where("id", "=", attemptId,)
      .execute();

    await completeGeneration({ attemptId, result: RESULT, db, },);

    expect(completes,).toBe(0,);
    const row = await db
      .selectFrom("generation_attempts",)
      .selectAll()
      .where("id", "=", attemptId,)
      .executeTakeFirstOrThrow();

    expect(row.generation_time_ms,).toBe(999,);
    expect(activeGenerations.has(attemptId,),).toBe(false,);
  });

  it("failGeneration against an already-cancelled row fires no error event", async () => {
    const { chatId, parentMessageId, } = await seedChatWithMessage();
    let errors = 0;
    const { attemptId, } = await startGenerationTracking({
      options: makeOptions(chatId, parentMessageId, `cas-fail-${randomUUID()}`,),
      db,
      events: {
        onError: () => {
          errors += 1;
        },
      },
    },);

    await db
      .updateTable("generation_attempts",)
      .set({ status: GenerationStatus.Cancelled, },)
      .where("id", "=", attemptId,)
      .execute();

    await failGeneration({ attemptId, error: new Error("boom",), db, },);

    expect(errors,).toBe(0,);
    const row = await db
      .selectFrom("generation_attempts",)
      .select("status",)
      .where("id", "=", attemptId,)
      .executeTakeFirstOrThrow();

    expect(row.status,).toBe(GenerationStatus.Cancelled,);
  });
});

describe("M5 — completed idempotency keys stay taken", () => {
  it("any-status lookup finds the key after completion", async () => {
    const { chatId, parentMessageId, } = await seedChatWithMessage();
    const key = `done-${randomUUID()}`;
    const { attemptId, } = await startGenerationTracking({
      options: makeOptions(chatId, parentMessageId, key,),
      db,
    },);

    await completeGeneration({ attemptId, result: RESULT, db, },);

    expect(await inflightActions.hasGenerationWithIdempotencyKey(db, key,),).toBe(true,);
  });
});
