// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActorMemories,
  insertActors,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import {
  loadInjectionHistory,
  loadKeyphraseCooldownHistory,
  loadMemoryCitations,
  resolveChatTurnNumber,
} from "./history";

describe("loadInjectionHistory", () => {
  test("keeps this chat's history when 200 newer rows belong to other chats", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const foreignRows = Array.from({ length: 201, }, (_, i,) => ({
        id: `foreign-${i}`,
        memory_id: `foreign-memory-${i}`,
        actor_id: "actor-1",
        user_id: null,
        action: "inject",
        details: JSON.stringify({ chatId: "other-chat", turnNumber: i + 1, },),
        created_at: `2026-12-05T00:00:${String(i % 60,).padStart(2, "0",)}Z`,
      }),);

      await db.insertInto("memory_audit_log",).values([
        ...foreignRows,
        {
          id: "target-row",
          memory_id: "target-memory",
          actor_id: "actor-1",
          user_id: null,
          action: "inject",
          details: JSON.stringify({ chatId: "target-chat", turnNumber: 42, },),
          created_at: "2026-01-01T00:00:00Z",
        },
      ],).execute();

      const history = await loadInjectionHistory(db, "target-chat",);
      expect(history.get("target-memory",),).toBe(42,);
      expect(history.size,).toBe(1,);
    } finally {
      sqlite.close();
    }
  });
});

/** Audit-row literal for keyphrase cooldown-history tests. */
function auditRow(
  id: string,
  memoryId: string,
  details: string,
  createdAt: string,
  action: "inject" | "create" = "inject",
) {
  return {
    id,
    memory_id: memoryId,
    actor_id: "actor-kp",
    user_id: null,
    action,
    details,
    created_at: createdAt,
  };
}

describe("resolveChatTurnNumber", () => {
  test("counts only the requested chat's messages and returns 0 when empty", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "turn-user", "Turn User", { id: "turn-user", } as never,);
      await insertChats(db, "Turn Chat", "turn-user", { id: "turn-chat", } as never,);
      await insertChats(db, "Other Chat", "turn-user", { id: "other-turn-chat", } as never,);
      await insertActors(db, "Turn Actor", { id: "turn-actor", } as never,);
      await insertMessages(db, "turn-chat", "turn-actor", "user", "first", { id: "turn-m1", } as never,);
      await insertMessages(db, "turn-chat", "turn-actor", "assistant", "second", { id: "turn-m2", } as never,);
      await insertMessages(db, "turn-chat", "turn-actor", "user", "third", { id: "turn-m3", } as never,);
      await insertMessages(db, "other-turn-chat", "turn-actor", "user", "elsewhere", { id: "turn-m4", } as never,);

      expect(await resolveChatTurnNumber(db, "turn-chat",),).toBe(3,);
      expect(await resolveChatTurnNumber(db, "other-turn-chat",),).toBe(1,);
      expect(await resolveChatTurnNumber(db, "empty-chat",),).toBe(0,);
    } finally {
      sqlite.close();
    }
  });
});

describe("loadKeyphraseCooldownHistory", () => {
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;

  test("keeps only this chat's unexpired keyphrase injections", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const now = Date.now();
      const isoAgo = (ms: number,) => new Date(now - ms,).toISOString();
      const keyphraseDetails = (chatId: string,) => JSON.stringify({ chatId, keyphrase: 1, },);
      const plainDetails = (chatId: string,) => JSON.stringify({ chatId, },);

      await db.insertInto("memory_audit_log",).values([
        auditRow("kp-target", "kp-target-mem", keyphraseDetails("kp-chat",), isoAgo(MINUTE,),),
        auditRow("kp-other-chat", "kp-other-mem", keyphraseDetails("other-chat",), isoAgo(MINUTE,),),
        auditRow("kp-not-keyphrase", "kp-plain-mem", plainDetails("kp-chat",), isoAgo(MINUTE,),),
        auditRow("kp-create", "kp-create-mem", keyphraseDetails("kp-chat",), isoAgo(MINUTE,), "create",),
        auditRow("kp-expired", "kp-old-mem", keyphraseDetails("kp-chat",), isoAgo(2 * HOUR,),),
      ],).execute();

      const history = await loadKeyphraseCooldownHistory(db, "kp-chat", HOUR, now,);

      expect(history,).toHaveLength(1,);
      expect(history[0]?.chatId,).toBe("kp-chat",);
      expect(history[0]?.memoryId,).toBe("kp-target-mem",);
      expect(Math.abs((history[0]?.at ?? 0) - (now - MINUTE),),).toBeLessThan(5_000,);
    } finally {
      sqlite.close();
    }
  });

  test("fans out keyphraseIds and falls back to memory_id", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const now = Date.now();
      const isoAgo = (ms: number,) => new Date(now - ms,).toISOString();

      await db.insertInto("memory_audit_log",).values([
        auditRow(
          "kp-fan",
          "kp-parent",
          JSON.stringify({ chatId: "fan-chat", keyphrase: 1, keyphraseIds: ["kp-a", "kp-b", 42, null,], },),
          isoAgo(1_000,),
        ),
        auditRow(
          "kp-fallback",
          "kp-fallback-mem",
          JSON.stringify({ chatId: "fan-chat", keyphrase: 1, keyphraseIds: "not-an-array", },),
          isoAgo(2_000,),
        ),
        auditRow(
          "kp-plain",
          "kp-plain-mem",
          JSON.stringify({ chatId: "fan-chat", keyphrase: 1, },),
          isoAgo(3_000,),
        ),
      ],).execute();

      const history = await loadKeyphraseCooldownHistory(db, "fan-chat", HOUR, now,);

      expect(history.map((entry,) => entry.memoryId),).toEqual([
        "kp-a",
        "kp-b",
        "kp-fallback-mem",
        "kp-plain-mem",
      ],);
    } finally {
      sqlite.close();
    }
  });

  test("skips non-object details without throwing and drops non-string keyphraseIds", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const now = Date.now();
      const isoAgo = (ms: number,) => new Date(now - ms,).toISOString();

      await db.insertInto("memory_audit_log",).values([
        auditRow(
          "kp-typed-ids",
          "kp-parent-2",
          JSON.stringify({ chatId: "bad-chat", keyphrase: 1, keyphraseIds: [123, null, {}, "kp-typed",], },),
          isoAgo(1_000,),
        ),
        auditRow("kp-array-details", "kp-array", JSON.stringify(["bad-chat", 1,],), isoAgo(1_500,),),
        auditRow("kp-scalar-details", "kp-scalar", "42", isoAgo(1_500,),),
        auditRow("kp-null-details", "kp-null", "null", isoAgo(1_500,),),
        auditRow(
          "kp-non-string-only",
          "kp-dropped",
          JSON.stringify({ chatId: "bad-chat", keyphrase: 1, keyphraseIds: [1, 2,], },),
          isoAgo(1_500,),
        ),
        auditRow("kp-valid", "kp-good", JSON.stringify({ chatId: "bad-chat", keyphrase: 1, },), isoAgo(2_000,),),
      ],).execute();

      const history = await loadKeyphraseCooldownHistory(db, "bad-chat", HOUR, now,);

      expect(history.map((entry,) => entry.memoryId),).toEqual(["kp-typed", "kp-good",],);
    } finally {
      sqlite.close();
    }
  });
});

/** Insert one actor memory row for citation-loader tests. */
async function insertCitationMemory(
  db: Kysely<DB>,
  id: string,
  actorId: string,
  overrides: Record<string, unknown> = {},
) {
  await insertActorMemories(db, actorId, `memory ${id}`, {
    id,
    source_message_ids: null,
    source_message_id: null,
    source_chat_id: null,
    source_chat_ids: null,
    ...overrides,
  } as never,);
}

/** Audit-row literal for citation-loader tests. */
function citationAuditRow(
  id: string,
  actorId: string,
  memoryId: string,
  details: unknown,
  createdAt: string,
) {
  return {
    id,
    memory_id: memoryId,
    actor_id: actorId,
    user_id: null,
    action: "inject" as const,
    details: typeof details === "string" ? details : JSON.stringify(details,),
    created_at: createdAt,
  };
}

describe("loadMemoryCitations", () => {
  test("derives kinds, dedupes by priority, filters ownership, and derives sourceRef", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const actorId = "cit-actor";
      const chatId = "cit-chat";
      await insertUsers(db, "cit-user", "Citation User", { id: "cit-user", } as never,);
      await insertChats(db, "Citation Chat", "cit-user", { id: "chat-a", } as never,);
      await insertActors(db, "Citation Actor", { id: actorId, } as never,);
      await insertActors(db, "Other Actor", { id: "other-actor", } as never,);
      await insertCitationMemory(db, "m1", actorId, {
        source_message_ids: JSON.stringify(["msg-1", "msg-2",],),
        source_message_id: "legacy-msg",
      },);

      await insertCitationMemory(db, "m2", actorId, { source_message_id: "single-msg", },);
      await insertCitationMemory(db, "m3", actorId, { source_message_ids: "not-json", source_chat_id: "chat-a", },);
      await insertCitationMemory(db, "m4", actorId, { source_chat_ids: JSON.stringify(["c-9",],), },);
      await insertCitationMemory(db, "m5", actorId,);
      await insertCitationMemory(db, "m-foreign", "other-actor",);

      await db.insertInto("memory_audit_log",).values([
        citationAuditRow(
          "r-newest",
          actorId,
          "m2",
          { chatId, citations: [{ memoryId: "m2", kind: "injected", reason: "prompt selection", },], },
          "2026-01-01T05:00:00Z",
        ),
        citationAuditRow(
          "r-legacy-normal",
          actorId,
          "m4",
          { chatId, memoryIds: ["m4", "m-foreign", "m-deleted",], },
          "2026-01-01T04:00:00Z",
        ),
        citationAuditRow(
          "r-legacy-kp",
          actorId,
          "m3",
          { chatId, keyphrase: true, keyphraseIds: ["m3", 42,], },
          "2026-01-01T03:00:00Z",
        ),
        citationAuditRow(
          "r-malformed",
          actorId,
          "m5",
          { chatId, citations: [{ memoryId: "m5", kind: "bogus", reason: "x", },], memoryIds: ["m5",], },
          "2026-01-01T02:30:00Z",
        ),
        citationAuditRow(
          "r-keyphrase-meta",
          actorId,
          "m1",
          { chatId, citations: [{ memoryId: "m1", kind: "keyphrase", reason: "keyphrase match", },], },
          "2026-01-01T02:00:00Z",
        ),
        citationAuditRow(
          "r-normal-meta",
          actorId,
          "m1",
          {
            chatId,
            citations: [
              { memoryId: "m1", kind: "injected", reason: "prompt selection", },
              { memoryId: "m2", kind: "semantic", reason: "semantic match", },
            ],
          },
          "2026-01-01T01:00:00Z",
        ),
        citationAuditRow(
          "r-other-chat",
          actorId,
          "m3",
          { chatId: "other-chat", memoryIds: ["m3",], },
          "2026-01-01T06:00:00Z",
        ),
        citationAuditRow(
          "r-other-actor",
          "other-actor",
          "m1",
          { chatId, memoryIds: ["m1",], },
          "2026-01-01T06:30:00Z",
        ),
      ],).execute();

      const citations = await loadMemoryCitations(db, actorId, chatId,);

      expect(citations,).toEqual([
        {
          memoryId: "m2",
          kind: "semantic",
          reason: "semantic match",
          sourceRef: "message:single-msg",
        },
        { memoryId: "m4", kind: "injected", reason: "injected", sourceRef: "chat:c-9", },
        { memoryId: "m3", kind: "keyphrase", reason: "keyphrase match", sourceRef: "chat:chat-a", },
        { memoryId: "m5", kind: "injected", reason: "injected", sourceRef: null, },
        { memoryId: "m1", kind: "keyphrase", reason: "keyphrase match", sourceRef: "message:msg-1", },
      ],);
    } finally {
      sqlite.close();
    }
  });

  test("filters by turnNumber and caps results by limit", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      const actorId = "cit-turn-actor";
      const chatId = "cit-turn-chat";
      await insertActors(db, "Turn Citation Actor", { id: actorId, } as never,);
      await insertCitationMemory(db, "m-a", actorId,);
      await insertCitationMemory(db, "m-b", actorId,);
      await insertCitationMemory(db, "m-c", actorId,);
      await db.insertInto("memory_audit_log",).values([
        citationAuditRow(
          "t-1",
          actorId,
          "m-a",
          { chatId, turnNumber: 1, memoryIds: ["m-a",], },
          "2026-01-01T01:00:00Z",
        ),
        citationAuditRow(
          "t-2a",
          actorId,
          "m-b",
          { chatId, turnNumber: 2, memoryIds: ["m-b",], },
          "2026-01-01T02:00:00Z",
        ),
        citationAuditRow(
          "t-2b",
          actorId,
          "m-c",
          { chatId, turnNumber: 2, memoryIds: ["m-c",], },
          "2026-01-01T03:00:00Z",
        ),
      ],).execute();

      const turnTwo = await loadMemoryCitations(db, actorId, chatId, { turnNumber: 2, },);
      expect(turnTwo.map((c,) => c.memoryId),).toEqual(["m-c", "m-b",],);

      const limited = await loadMemoryCitations(db, actorId, chatId, { turnNumber: 2, limit: 1, },);
      expect(limited.map((c,) => c.memoryId),).toEqual(["m-c",],);
    } finally {
      sqlite.close();
    }
  });
});
