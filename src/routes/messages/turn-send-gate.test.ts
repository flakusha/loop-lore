// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Turn send gate: one 409 vocabulary for pending decisions, paused chats and
 * strict turn order. The pure verdict is pinned separately from the DB wrapper
 * so a caller cannot drift the reason codes or silently allow a blocked turn.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { MessageRole, TurnStrategy, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertChats, insertMessages, insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { enforceTurnSendGate, evaluateTurnSendGate, type TurnSendGateInputs, } from "./turn-send-gate";

const base: TurnSendGateInputs = {
  chatType: "direct",
  storyState: null,
  turnStrategy: null,
  sendingActorId: "user",
  currentSpeakerId: null,
  eligibleActorIds: [],
  pendingDecision: null,
};

let db: Kysely<DB>;
let ownerId: string;
let otherId: string;

/** Message FKs require actor rows; `insertUsers` only writes users. */
async function insertActor(id: string, name: string,): Promise<void> {
  await db.insertInto("actors",).values({
    id,
    actor_type: "user",
    display_name: name,
    user_id: id,
    owner_id: id,
    agent_type: "none",
    settings: "{}",
    row_version: 0,
    visibility: "private",
    import_spec: "{}",
  },).execute();
}

/** Parse a gate rejection body without assuming any extra fields. */
async function reasonOf(res: Response | null,): Promise<{ status: number; reason?: string; speaker?: string }> {
  if (!res) { return { status: 200, }; }
  const body = await res.json() as { data?: { reason?: string; currentSpeakerId?: string } };
  return { status: res.status, reason: body.data?.reason, speaker: body.data?.currentSpeakerId, };
}

describe("evaluateTurnSendGate", () => {
  test("pending choice and pending question are distinct reasons", () => {
    const choice = evaluateTurnSendGate({
      ...base,
      pendingDecision: { kind: "choice", id: "c1", sceneIndex: 3, },
    },);

    expect(choice.status,).toBe("block",);
    if (choice.status === "block") {
      expect(choice.reason,).toBe("pending_choice",);
      expect(choice.data.sceneIndex,).toBe(3,);
    }

    const question = evaluateTurnSendGate({
      ...base,
      pendingDecision: { kind: "question", id: "q1", sceneIndex: 1, },
    },);

    expect(question.status,).toBe("block",);
    if (question.status === "block") { expect(question.reason,).toBe("pending_question",); }
  });

  test("paused chat uses the shared story_state helper", () => {
    const verdict = evaluateTurnSendGate({ ...base, storyState: JSON.stringify({ isPaused: true, },), },);
    expect(verdict.status,).toBe("block",);
    if (verdict.status === "block") { expect(verdict.reason,).toBe("chat_paused",); }
  });

  test("strict turn order blocks a non-current participant", () => {
    for (const strategy of [TurnStrategy.RoundRobin, TurnStrategy.SceneBased,]) {
      const verdict = evaluateTurnSendGate({
        ...base,
        chatType: "group",
        turnStrategy: strategy,
        sendingActorId: "user",
        currentSpeakerId: "npc",
        eligibleActorIds: ["user", "npc",],
      },);

      expect(verdict.status,).toBe("block",);
      if (verdict.status === "block") { expect(verdict.reason,).toBe("not_your_turn",); }
    }
  });

  test("non-blocking paths stay allowed", () => {
    expect(evaluateTurnSendGate(base,).status,).toBe("allow",);
    expect(
      evaluateTurnSendGate({
        ...base,
        chatType: "group",
        turnStrategy: TurnStrategy.RoundRobin,
        currentSpeakerId: "npc",
        eligibleActorIds: ["user", "npc",],
        sendingActorId: "user",
      },).status,
    ).toBe("block",); // control: same inputs are genuinely blocking

    for (
      const inputs of [
        {
          ...base,
          chatType: "group",
          turnStrategy: TurnStrategy.Initiative,
          currentSpeakerId: "npc",
          eligibleActorIds: ["user", "npc",],
        },
        {
          ...base,
          chatType: "group",
          turnStrategy: TurnStrategy.RoundRobin,
          currentSpeakerId: "npc",
          eligibleActorIds: [],
        },
        {
          ...base,
          chatType: "group",
          turnStrategy: TurnStrategy.RoundRobin,
          currentSpeakerId: "user",
          eligibleActorIds: ["user", "npc",],
        },
        {
          ...base,
          chatType: "group",
          turnStrategy: TurnStrategy.RoundRobin,
          currentSpeakerId: "npc",
          eligibleActorIds: ["npc",],
        },
        {
          ...base,
          chatType: "group",
          turnStrategy: TurnStrategy.RoundRobin,
          currentSpeakerId: null,
          eligibleActorIds: ["user",],
        },
      ] satisfies TurnSendGateInputs[]
    ) {
      expect(evaluateTurnSendGate(inputs,).status,).toBe("allow",);
    }
  });
});

describe("enforceTurnSendGate", () => {
  beforeAll(async () => {
    createLogger({ level: "error", },);
    const created = await createTestDb();
    db = created.db;
    ownerId = uid();
    otherId = uid();
    await insertUsers(db, "owner", "Owner", { id: ownerId, } as never,);
    await insertUsers(db, "other", "Other", { id: otherId, } as never,);
    await insertActor(ownerId, "Owner",);
    await insertActor(otherId, "Other",);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("paused chat gets a machine-readable 409", async () => {
    const chat = await insertChats(db, "Paused", ownerId, {
      story_state: JSON.stringify({ isPaused: true, },),
    },);

    await db.insertInto("chat_participants",).values({ chat_id: chat, actor_id: ownerId, role_in_chat: "member", },)
      .execute();

    expect(await reasonOf(await enforceTurnSendGate(db, chat, ownerId,),),).toEqual({
      status: 409,
      reason: "chat_paused",
    },);
  });

  test("strict group turn order rejects the non-current participant", async () => {
    const chat = await insertChats(db, "Strict", ownerId, { type: "group", turn_strategy: TurnStrategy.RoundRobin, },);
    for (const id of [ownerId, otherId,]) {
      await db.insertInto("chat_participants",).values({ chat_id: chat, actor_id: id, role_in_chat: "member", },)
        .execute();
    }

    await insertMessages(db, chat, otherId, MessageRole.Assistant, "my turn",);

    expect(await reasonOf(await enforceTurnSendGate(db, chat, ownerId,),),).toEqual({
      status: 409,
      reason: "not_your_turn",
      speaker: otherId,
    },);

    // Impersonation is resolved from the participant row before the verdict.
    await db.updateTable("chat_participants",).set({ impersonate_actor_id: otherId, },)
      .where("chat_id", "=", chat,).where("actor_id", "=", ownerId,).execute();

    expect(await enforceTurnSendGate(db, chat, ownerId,),).toBeNull();
  });

  test("strict group turn order maps impersonated user messages to the character", async () => {
    const chat = await insertChats(db, "Strict Impersonated", ownerId, {
      type: "group",
      turn_strategy: TurnStrategy.RoundRobin,
    },);

    for (const id of [ownerId, otherId,]) {
      await db.insertInto("chat_participants",).values({ chat_id: chat, actor_id: id, role_in_chat: "member", },)
        .execute();
    }

    await db.updateTable("chat_participants",).set({ impersonate_actor_id: otherId, },)
      .where("chat_id", "=", chat,).where("actor_id", "=", ownerId,).execute();

    // A user's impersonated send persists actor_id = real user, not the
    // impersonated character.
    await insertMessages(db, chat, ownerId, MessageRole.User, "spoken as other",);

    // Sending as the expected impersonated character passes.
    expect(await enforceTurnSendGate(db, chat, ownerId,),).toBeNull();

    // A different participant is still blocked, and the reported current
    // speaker is the effective impersonated identity.
    const thirdId = uid();
    await insertUsers(db, "third", "Third", { id: thirdId, } as never,);
    await insertActor(thirdId, "Third",);
    await db.insertInto("chat_participants",).values({ chat_id: chat, actor_id: thirdId, role_in_chat: "member", },)
      .execute();

    expect(await reasonOf(await enforceTurnSendGate(db, chat, thirdId,),),).toEqual({
      status: 409,
      reason: "not_your_turn",
      speaker: otherId,
    },);
  });

  test("freeform group and direct chats do not claim a turn", async () => {
    const freeform = await insertChats(db, "Freeform", ownerId, {
      type: "group",
      turn_strategy: TurnStrategy.Initiative,
    },);

    for (const id of [ownerId, otherId,]) {
      await db.insertInto("chat_participants",).values({ chat_id: freeform, actor_id: id, role_in_chat: "member", },)
        .execute();
    }

    await insertMessages(db, freeform, otherId, MessageRole.Assistant, "freeform",);
    expect(await enforceTurnSendGate(db, freeform, ownerId,),).toBeNull();

    const direct = await insertChats(db, "Direct", ownerId, {},);
    expect(await enforceTurnSendGate(db, direct, ownerId,),).toBeNull();
  });

  test("same-second messages resolve the later-inserted one as current speaker", async () => {
    const chat = await insertChats(db, "Tie", ownerId, {
      type: "group",
      turn_strategy: TurnStrategy.RoundRobin,
    },);

    for (const id of [ownerId, otherId,]) {
      await db.insertInto("chat_participants",).values({ chat_id: chat, actor_id: id, role_in_chat: "member", },)
        .execute();
    }

    // Two visible messages inside one created_at second: the tie must be
    // broken by insertion order, not by SQLite scan order.
    await insertMessages(db, chat, ownerId, MessageRole.User, "first", { created_at: "2026-12-07 12:00:00", },);
    await insertMessages(db, chat, otherId, MessageRole.Assistant, "second", { created_at: "2026-12-07 12:00:00", },);

    expect(await reasonOf(await enforceTurnSendGate(db, chat, ownerId,),),).toEqual({
      status: 409,
      reason: "not_your_turn",
      speaker: otherId,
    },);
  });

  test("an unknown chat leaves the send to the access gate", async () => {
    expect(await enforceTurnSendGate(db, uid(), ownerId,),).toBeNull();
  });
});
