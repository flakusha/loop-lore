// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertMessages, insertUsers, } from "../../test-utils/insert-helpers";
import { loadInjectionHistory, loadKeyphraseCooldownHistory, resolveChatTurnNumber, } from "./history";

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
