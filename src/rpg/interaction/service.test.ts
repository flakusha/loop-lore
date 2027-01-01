// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { sql, } from "kysely";
import { InteractionOutcome, } from "../../db/enums";
import { loadOpenFailedChecks, } from "../../immersion/pending-consequences";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertCharacterStats, insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import { getRecentInteractions, resolveInteraction, } from "./service";

const withForcedDie = async (value: number, run: () => Promise<void>,): Promise<void> => {
  const original = crypto.getRandomValues;
  Object.defineProperty(crypto, "getRandomValues", {
    configurable: true,
    value: (array: Uint32Array,) => {
      array[0] = value - 1;
      return array;
    },
  },);

  try {
    await run();
  } finally {
    Object.defineProperty(crypto, "getRandomValues", { configurable: true, value: original, },);
  }
};

describe("interaction service", () => {
  test("persists the shared roll inputs, outcome, and state changes", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "user-1", "User 1", { id: "user-1", },);
    await insertActors(db, "Actor 1", { id: "actor-1", user_id: "user-1", owner_id: "user-1", },);
    await insertChats(db, "Chat 1", "user-1", { id: "chat-1", },);
    await insertCharacterStats(db, "actor-1", 10, 10, 10, { int: 18, },);
    let resolution: Awaited<ReturnType<typeof resolveInteraction>> | undefined;
    await withForcedDie(20, async () => {
      resolution = await resolveInteraction(db, {
        command: "study",
        category: "intellect",
        actorId: "actor-1",
        chatId: "chat-1",
        skill: "intellect",
        difficulty: 10,
        modifiers: [{ source: "equipment", value: 2, },],
        stateChange: () => ({ insight: 1, }),
      },);
    },);

    expect(resolution?.outcome,).toBe(InteractionOutcome.CriticalSuccess,);
    const row = await db
      .selectFrom("interaction_logs",)
      .select([
        "roll_raw_total",
        "roll_total",
        "roll_margin",
        "roll_values",
        "state_changes",
        "outcome",
      ],)
      .where("chat_id", "=", "chat-1",)
      .executeTakeFirstOrThrow();

    expect(row.roll_raw_total,).toBe(20,);
    expect(row.roll_total,).toBe(26,);
    expect(row.roll_margin,).toBe(16,);
    expect(row.roll_values,).toBe("[20]",);
    expect(row.state_changes,).toBe('{"insight":1}',);
    expect(row.outcome,).toBe("critical_success",);

    const recent = await getRecentInteractions(db, { chatId: "chat-1", },);
    expect(recent[0]?.advantage,).toBe("normal",);
    expect(recent[0]?.modifiers,).toEqual([
      { source: "ability.int", value: 4, },
      { source: "equipment", value: 2, },
    ],);

    expect(recent[0]?.stateChanges,).toEqual({ insight: 1, },);
  });

  test("blocks and persists interactions with missing materials", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "user-1", "User 1", { id: "user-1", },);
    await insertActors(db, "Actor 1", { id: "actor-1", user_id: "user-1", owner_id: "user-1", },);
    await insertChats(db, "Chat 1", "user-1", { id: "chat-1", },);
    const resolution = await resolveInteraction(db, {
      command: "craft",
      category: "economy",
      actorId: "actor-1",
      chatId: "chat-1",
      skill: "intellect",
      difficulty: 10,
      requirements: [{ itemName: "rope", quantity: 1, },],
    },);

    expect(resolution.outcome,).toBe(InteractionOutcome.Blocked,);
    expect(resolution.id,).not.toBeNull();
    const row = await db
      .selectFrom("interaction_logs",)
      .select(["outcome", "roll_total", "result",],)
      .where("chat_id", "=", "chat-1",)
      .executeTakeFirstOrThrow();

    expect(row.outcome,).toBe(InteractionOutcome.Blocked,);
    expect(row.roll_total,).toBeNull();
    expect(row.result,).toContain("rope x1",);
  });

  test("cancels advantage + disadvantage sources to normal and logs the marker", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "user-1", "User 1", { id: "user-1", },);
    await insertActors(db, "Actor 1", { id: "actor-1", user_id: "user-1", owner_id: "user-1", },);
    await insertChats(db, "Chat 1", "user-1", { id: "chat-1", },);

    await resolveInteraction(db, {
      command: "study",
      category: "intellect",
      actorId: "actor-1",
      chatId: "chat-1",
      skill: "intellect",
      difficulty: 10,
      modifiers: [
        { source: "advantage", value: 0, },
        { source: "disadvantage", value: 0, },
        { source: "equipment", value: 2, },
      ],
    },);

    await resolveInteraction(db, {
      command: "study",
      category: "intellect",
      actorId: "actor-1",
      chatId: "chat-1",
      skill: "intellect",
      difficulty: 10,
      modifiers: [{ source: "talent", value: 0, type: "advantage", },],
    },);

    await resolveInteraction(db, {
      command: "study",
      category: "intellect",
      actorId: "actor-1",
      chatId: "chat-1",
      skill: "intellect",
      difficulty: 10,
      modifiers: [{ source: "curse", value: 0, type: "disadvantage", },],
    },);

    await resolveInteraction(db, {
      command: "study",
      category: "intellect",
      actorId: "actor-1",
      chatId: "chat-1",
      skill: "intellect",
      difficulty: 10,
      modifiers: [{ source: "advantage", value: 2, type: "bonus", },],
    },);

    await resolveInteraction(db, {
      command: "study",
      category: "intellect",
      actorId: "actor-1",
      chatId: "chat-1",
      skill: "intellect",
      difficulty: 10,
      modifiers: [
        { source: "advantage", value: 0, },
        { source: "advantage", value: 0, },
        { source: "disadvantage", value: 0, },
      ],
    },);

    await resolveInteraction(db, {
      command: "study",
      category: "intellect",
      actorId: "actor-1",
      chatId: "chat-1",
      skill: "intellect",
      difficulty: 10,
      modifiers: [
        { source: "advantage", value: 0, },
        { source: "advantage", value: 0, },
      ],
    },);

    const rows = await db
      .selectFrom("interaction_logs",)
      .select(["roll_mode", "modifiers",],)
      .where("chat_id", "=", "chat-1",)
      .orderBy(sql`rowid`, "asc",)
      .execute();

    expect(rows.map((row,) => row.roll_mode),).toEqual([
      "normal",
      "advantage",
      "disadvantage",
      "normal",
      "normal",
      "advantage",
    ],);

    const cancelled = JSON.parse(rows[0]!.modifiers ?? "[]",) as Array<{ source: string; value: number }>;
    expect(cancelled,).toContainEqual({ source: "system.cancel", value: 0, },);
    expect(cancelled,).toContainEqual({ source: "equipment", value: 2, },);
    const bonusOnly = JSON.parse(rows[3]!.modifiers ?? "[]",) as Array<
      { source: string; value: number; type?: string }
    >;

    expect(bonusOnly,).toContainEqual({ source: "advantage", value: 2, type: "bonus", },);
    expect(bonusOnly.some((modifier,) => modifier.source === "system.cancel"),).toBe(false,);
    const duplicatedCancelled = JSON.parse(rows[4]!.modifiers ?? "[]",) as Array<{ source: string; value: number }>;
    expect(duplicatedCancelled,).toContainEqual({ source: "system.cancel", value: 0, },);
  });

  test("records natural-one critical failures", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "user-1", "User 1", { id: "user-1", },);
    await insertActors(db, "Actor 1", { id: "actor-1", user_id: "user-1", owner_id: "user-1", },);
    await insertChats(db, "Chat 1", "user-1", { id: "chat-1", },);
    let resolution: Awaited<ReturnType<typeof resolveInteraction>> | undefined;
    await withForcedDie(1, async () => {
      resolution = await resolveInteraction(db, {
        command: "hide",
        category: "stealth",
        actorId: "actor-1",
        chatId: "chat-1",
        skill: "stealth",
        difficulty: 10,
      },);
    },);

    expect(resolution?.outcome,).toBe(InteractionOutcome.CriticalFailure,);
    expect(resolution?.margin,).toBe(-9,);
  });

  test("a failed check writes exactly one open failed-check consequence", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "user-1", "User 1", { id: "user-1", },);
    await insertActors(db, "Actor 1", { id: "actor-1", user_id: "user-1", owner_id: "user-1", },);
    await insertChats(db, "Chat 1", "user-1", { id: "chat-1", },);
    await withForcedDie(1, async () => {
      await resolveInteraction(db, {
        command: "hide",
        category: "stealth",
        actorId: "actor-1",
        chatId: "chat-1",
        skill: "stealth",
        difficulty: 10,
      },);
    },);

    const rows = await db
      .selectFrom("immersion_failed_checks",)
      .selectAll()
      .where("chat_id", "=", "chat-1",)
      .execute();

    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.actor_id,).toBe("actor-1",);
    expect(rows[0]?.blocked_action,).toBe("stealth",);
    expect(rows[0]?.source,).toBe("dice",);
    expect(rows[0]?.reason,).toContain("stealth check failed",);
    expect(rows[0]?.resolved_at,).toBeNull();

    // The consumer side reads the row back through the default loader.
    const open = await loadOpenFailedChecks(db, { chatId: "chat-1", actorId: "actor-1", },);
    expect(open,).toHaveLength(1,);
    expect(open[0]?.blockedAction,).toBe("stealth",);
  });

  test("a successful check writes no failed-check consequence", async () => {
    const { db, } = await createTestDb();
    await insertUsers(db, "user-1", "User 1", { id: "user-1", },);
    await insertActors(db, "Actor 1", { id: "actor-1", user_id: "user-1", owner_id: "user-1", },);
    await insertChats(db, "Chat 1", "user-1", { id: "chat-1", },);
    await withForcedDie(20, async () => {
      await resolveInteraction(db, {
        command: "study",
        category: "intellect",
        actorId: "actor-1",
        chatId: "chat-1",
        skill: "intellect",
        difficulty: 10,
      },);
    },);

    const rows = await db
      .selectFrom("immersion_failed_checks",)
      .selectAll()
      .execute();

    expect(rows,).toEqual([],);
  });
});
