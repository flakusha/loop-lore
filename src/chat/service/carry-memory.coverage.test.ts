// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage tests for `carryMemory` (src/chat/service/carry-memory.ts).
 *
 * Contract: actor_memories rows whose source_chat_id points at the source
 * chat are copied with a fresh id and the new chat id; memories of other
 * chats are untouched; empty source chat is a no-op.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActorMemories,
  insertActors,
  insertChats,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { carryMemory, } from "./carry-memory";

describe("carryMemory", () => {
  let db: Kysely<DB>;
  const userId = crypto.randomUUID();
  const actorId = crypto.randomUUID();
  const sourceChatId = crypto.randomUUID();
  const targetChatId = crypto.randomUUID();
  const otherChatId = crypto.randomUUID();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());

    await insertUsers(db, "carry-mem-user", "Carry User", { id: userId, } as never,);
    await insertActors(db, "Carry Actor", { id: actorId, user_id: userId, owner_id: userId, } as never,);
    await insertChats(db, "Source", userId, { id: sourceChatId, } as never,);
    await insertChats(db, "Target", userId, { id: targetChatId, } as never,);
    await insertChats(db, "Other", userId, { id: otherChatId, } as never,);

    await insertActorMemories(db, actorId, "source memory one", {
      id: "mem-src-1",
      source_chat_id: sourceChatId,
      importance: 5,
    } as never,);

    await insertActorMemories(db, actorId, "source memory two", {
      id: "mem-src-2",
      source_chat_id: sourceChatId,
      importance: 2,
    } as never,);

    await insertActorMemories(db, actorId, "unrelated memory", {
      id: "mem-other-1",
      source_chat_id: otherChatId,
      importance: 1,
    } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("copies all source-chat memories into the target chat with fresh ids", async () => {
    await carryMemory(db, sourceChatId, targetChatId,);

    const copied = await db
      .selectFrom("actor_memories",)
      .selectAll()
      .where("source_chat_id", "=", targetChatId,)
      .execute();

    expect(copied,).toHaveLength(2,);
    expect(copied.map((m,) => m.content).sort(),).toEqual(["source memory one", "source memory two",],);
    // Fresh ids — no id collision with the originals.
    expect(copied.map((m,) => m.id),).not.toContain("mem-src-1",);
    expect(copied.map((m,) => m.id),).not.toContain("mem-src-2",);
    // Field fidelity on the first copy.
    const one = copied.find((m,) => m.content === "source memory one");
    expect(one?.actor_id,).toBe(actorId,);
    expect(one?.importance,).toBe(5,);
  });

  test("leaves source and unrelated chat memories untouched", async () => {
    const source = await db
      .selectFrom("actor_memories",)
      .selectAll()
      .where("source_chat_id", "=", sourceChatId,)
      .execute();

    expect(source,).toHaveLength(2,);
    expect(source.map((m,) => m.id).sort(),).toEqual(["mem-src-1", "mem-src-2",],);

    const other = await db
      .selectFrom("actor_memories",)
      .selectAll()
      .where("source_chat_id", "=", otherChatId,)
      .execute();

    expect(other,).toHaveLength(1,);
  });

  test("no-op when the source chat has no memories", async () => {
    const emptyChatId = crypto.randomUUID();
    await insertChats(db, "Empty", userId, { id: emptyChatId, } as never,);

    await carryMemory(db, emptyChatId, targetChatId,);

    const still = await db
      .selectFrom("actor_memories",)
      .selectAll()
      .where("source_chat_id", "=", targetChatId,)
      .execute();

    expect(still,).toHaveLength(2,);
  });

  test("carries pin, privacy, scope and recall metadata unchanged", async () => {
    const secretId = crypto.randomUUID();
    await insertActorMemories(db, actorId, "private dragon memory", {
      id: secretId,
      source_chat_id: sourceChatId,
      pinned: "pinned",
      privacy: "private",
      scope: "timeline",
      confidence: 0.4,
      keywords: '["dragon"]',
      shareability: JSON.stringify({ shareProbability: 0.25, trustedActorIds: [actorId,], blockedActorIds: [], },),
      review_status: "pending",
      timeline_id: "prime",
      extraction_kind: "carry_forward",
      strength: 0.6,
      decay_rate: 0.1,
      expires_at: "2099-01-01T00:00:00Z",
      source_message_ids: '["msg-1"]',
      source_chat_ids: '["chat-a"]',
      context_window_start: "day-1",
      context_window_end: "day-2",
    } as never,);

    const original = await db
      .selectFrom("actor_memories",)
      .selectAll()
      .where("id", "=", secretId,)
      .executeTakeFirstOrThrow();

    await carryMemory(db, sourceChatId, targetChatId,);
    const carried = await db
      .selectFrom("actor_memories",)
      .selectAll()
      .where("content", "=", "private dragon memory",)
      .where("source_chat_id", "=", targetChatId,)
      .executeTakeFirstOrThrow();

    expect(carried.id,).not.toBe(original.id,);
    expect(carried.confidence,).toBe(0.4,);
    expect(carried.keywords,).toBe('["dragon"]',);
    const columns = [
      "actor_id",
      "content",
      "memory_type",
      "confidence",
      "importance",
      "keywords",
      "created_at",
      "updated_at",
      "expires_at",
      "decay_rate",
      "strength",
      "last_accessed_at",
      "source_message_id",
      "context",
      "world_id",
      "user_id",
      "scope",
      "pinned",
      "privacy",
      "review_status",
      "shareability",
      "source_message_ids",
      "source_chat_ids",
      "extraction_kind",
      "context_window_start",
      "context_window_end",
      "emotion_impact",
      "timeline_id",
    ] as const;

    for (const column of columns) { expect(carried[column],).toEqual(original[column],); }
  });
});
