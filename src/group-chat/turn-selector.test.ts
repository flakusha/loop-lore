// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for group-chat turn selection gates and the @mention override.
 *
 * Non-group chats, paused chats, and chats without AI participants select
 * nobody. An @mention short-circuits strategy selection entirely, so these
 * tests never touch the TurnManager path.
 */
import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import {
  ActorType,
  AgentType,
  ChatType,
  MessageContentType,
  MessageRole,
  ModelRole,
  TurnStrategy,
} from "../db/enums";
import type { DB, } from "../db/schema";
import { triggerGroupCascade, } from "../generation/auto-gen/group-cascade";
import { registerProvider, unregisterProvider, } from "../generation/providers/registry";
import { createTestDb, } from "../test-utils/create-test-db";
import { installFakeLogger, } from "../test-utils/fake-logger";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertLocations,
  insertMessages,
  insertModelRoleOverrides,
  insertUsers,
  insertWorlds,
} from "../test-utils/insert-helpers";
import { MockLLMProvider, } from "../test-utils/mock-provider";
import { TURN_SELECTION_STOP, } from "../turning/classifier-selection";
import { uid, } from "../utils";
import { selectNextGroupActor, } from "./turn-selector";

async function seedUser(): Promise<{ db: Kysely<DB>; userId: string }> {
  const { db, } = await createTestDb();
  const userId = uid();
  await insertUsers(db, `user-${userId}`, "Owner", { id: userId, } as never,);
  return { db, userId, };
}

describe("selectNextGroupActor", () => {
  test("null for non-group chats", async () => {
    const { db, userId, } = await seedUser();
    try {
      const chatId = uid();
      await insertChats(db, "Direct", userId, { id: chatId, type: ChatType.Direct, },);
      expect(await selectNextGroupActor({ db, chatId, },),).toBeNull();
    } finally {
      await db.destroy();
    }
  });

  test("null when paused via story_state", async () => {
    const { db, userId, } = await seedUser();
    try {
      const chatId = uid();
      await insertChats(db, "Paused", userId, {
        id: chatId,
        type: ChatType.Group,
        story_state: '{"isPaused":true}',
      },);

      const actorId = uid();
      await insertActors(db, "Luna", {
        id: actorId,
        actor_type: ActorType.Character,
        agent_type: AgentType.Ai,
      },);

      await insertChatParticipants(db, chatId, actorId,);
      expect(await selectNextGroupActor({ db, chatId, },),).toBeNull();
    } finally {
      await db.destroy();
    }
  });

  test("null without AI participants", async () => {
    const { db, userId, } = await seedUser();
    try {
      const chatId = uid();
      await insertChats(db, "Humans", userId, { id: chatId, type: ChatType.Group, },);
      const actorId = uid();
      await insertActors(db, "Human", {
        id: actorId,
        actor_type: ActorType.User,
        agent_type: AgentType.Ai,
      },);

      await insertChatParticipants(db, chatId, actorId,);
      expect(await selectNextGroupActor({ db, chatId, },),).toBeNull();
    } finally {
      await db.destroy();
    }
  });

  test("@mention override returns the mentioned actor", async () => {
    const { db, userId, } = await seedUser();
    try {
      const chatId = uid();
      await insertChats(db, "Party", userId, { id: chatId, type: ChatType.Group, },);
      const luna = uid();
      const max = uid();
      await insertActors(db, "Luna", {
        id: luna,
        actor_type: ActorType.Character,
        agent_type: AgentType.Ai,
      },);

      await insertActors(db, "Max", {
        id: max,
        actor_type: ActorType.Character,
        agent_type: AgentType.Ai,
      },);

      await insertChatParticipants(db, chatId, luna,);
      await insertChatParticipants(db, chatId, max,);
      expect(await selectNextGroupActor({ db, chatId, userMessage: "@Max your turn", },),).toBe(
        max,
      );
    } finally {
      await db.destroy();
    }
  });

  test("strategy path selects among AI participants", async () => {
    const { db, userId, } = await seedUser();
    try {
      const chatId = uid();
      await insertChats(db, "Strategy", userId, {
        id: chatId,
        type: ChatType.Group,
        turn_strategy: TurnStrategy.RoundRobin,
      },);

      const luna = uid();
      const max = uid();
      await insertActors(db, "Luna", {
        id: luna,
        actor_type: ActorType.Character,
        agent_type: AgentType.Ai,
      },);

      await insertActors(db, "Max", {
        id: max,
        actor_type: ActorType.Character,
        agent_type: AgentType.Ai,
      },);

      await insertChatParticipants(db, chatId, luna,);
      await insertChatParticipants(db, chatId, max,);
      const selected = await selectNextGroupActor({ db, chatId, },);
      expect([luna, max,].includes(selected ?? "",),).toBe(true,);
    } finally {
      await db.destroy();
    }
  });
});

describe("skip cooldown + mute parity (turn-talkativity-skip AC6 / moderation AC3)", () => {
  /** Seed a RoundRobin group chat with two AI characters. */
  async function seedGroup(
    db: Kysely<DB>,
    userId: string,
  ): Promise<{ chatId: string; luna: string; max: string }> {
    const chatId = uid();
    await insertChats(db, "Group", userId, {
      id: chatId,
      type: ChatType.Group,
      turn_strategy: TurnStrategy.RoundRobin,
    },);

    const luna = uid();
    const max = uid();
    await insertActors(db, "Luna", {
      id: luna,
      actor_type: ActorType.Character,
      agent_type: AgentType.Ai,
    },);

    await insertActors(db, "Max", {
      id: max,
      actor_type: ActorType.Character,
      agent_type: AgentType.Ai,
    },);

    await insertChatParticipants(db, chatId, luna,);
    await insertChatParticipants(db, chatId, max,);
    return { chatId, luna, max, };
  }

  /** Mute an existing participant row (avoid duplicate-key inserts). */
  async function mute(db: Kysely<DB>, chatId: string, actorId: string,): Promise<void> {
    await db
      .updateTable("chat_participants",)
      .set({ muted_until: new Date(Date.now() + 3_600_000,).toISOString(), },)
      .where("chat_id", "=", chatId,)
      .where("actor_id", "=", actorId,)
      .execute();
  }

  test("mentioned actor in skip cooldown falls through to strategy selection", async () => {
    const { db, userId, } = await seedUser();
    try {
      const { chatId, luna, max, } = await seedGroup(db, userId,);
      // Fresh turn_skip by Max: the mention must not summon him.
      await insertMessages(
        db,
        chatId,
        max,
        MessageRole.System,
        "skips this beat (hold)",
        { content_type: MessageContentType.TurnSkip, },
      );

      const selected = await selectNextGroupActor({
        db,
        chatId,
        userMessage: "@Max, your turn",
      },);

      expect(selected,).toBe(luna,);
    } finally {
      await db.destroy();
    }
  });

  test("muted actor is not mention-eligible", async () => {
    const { db, userId, } = await seedUser();
    try {
      const { chatId, luna, max, } = await seedGroup(db, userId,);
      await mute(db, chatId, max,);
      const selected = await selectNextGroupActor({
        db,
        chatId,
        userMessage: "@Max, your turn",
      },);

      expect(selected,).toBe(luna,);
    } finally {
      await db.destroy();
    }
  });

  test("muted actor excluded from strategy selection; all-muted yields null", async () => {
    const { db, userId, } = await seedUser();
    try {
      const { chatId, luna, max, } = await seedGroup(db, userId,);
      await mute(db, chatId, max,);
      for (let attempt = 0; attempt < 3; attempt++) {
        const selected = await selectNextGroupActor({ db, chatId, },);
        expect(selected,).toBe(luna,);
      }

      await mute(db, chatId, luna,);
      expect(await selectNextGroupActor({ db, chatId, },),).toBeNull();
    } finally {
      await db.destroy();
    }
  });

  test("non-mention auto-advance never selects an impersonated actor", async () => {
    const { db, userId, } = await seedUser();
    try {
      const { chatId, luna, max, } = await seedGroup(db, userId,);
      await db
        .updateTable("chat_participants",)
        .set({ impersonate_actor_id: luna, },)
        .where("chat_id", "=", chatId,)
        .where("actor_id", "=", max,)
        .execute();

      for (let attempt = 0; attempt < 3; attempt++) {
        expect(await selectNextGroupActor({ db, chatId, },),).toBe(max,);
      }
    } finally {
      await db.destroy();
    }
  });

  test("sibling-chat impersonation excludes in scope; other timeline/location stays eligible", async () => {
    const { db, userId, } = await seedUser();
    try {
      const worldId = uid();
      await insertWorlds(db, userId, "Scope World", { id: worldId, },);
      const locId = uid();
      const farLocId = uid();
      await insertLocations(db, worldId, "Here", { id: locId, },);
      await insertLocations(db, worldId, "Far", { id: farLocId, },);

      const luna = uid();
      const max = uid();
      for (const [id, name,] of [[luna, "Luna",], [max, "Max",],] as const) {
        await insertActors(db, name, {
          id,
          actor_type: ActorType.Character,
          agent_type: AgentType.Ai,
        },);
      }

      const seedGroupChat = async (
        id: string,
        timelineId: string,
        locationId: string,
      ): Promise<void> => {
        await insertChats(db, `Scope ${id}`, userId, {
          id,
          type: ChatType.Group,
          turn_strategy: TurnStrategy.RoundRobin,
          world_id: worldId,
          current_location_id: locationId,
          timeline_id: timelineId,
        },);

        await insertChatParticipants(db, id, luna,);
        await insertChatParticipants(db, id, max,);
      };

      const chatId = uid();
      const altChat = uid();
      const farChat = uid();
      await seedGroupChat(chatId, "prime", locId,);
      await seedGroupChat(altChat, "alt", locId,);
      await seedGroupChat(farChat, "prime", farLocId,);

      // Sibling chat in the same world+location+timeline impersonates Luna.
      const siblingId = uid();
      await insertChats(db, "Sibling", userId, {
        id: siblingId,
        type: ChatType.Group,
        world_id: worldId,
        current_location_id: locId,
        timeline_id: "prime",
      },);

      await insertChatParticipants(db, siblingId, max, { impersonate_actor_id: luna, },);

      // The mention cannot select the excluded actor -> falls through to strategy.
      expect(await selectNextGroupActor({ db, chatId, userMessage: "@Luna", },),).toBe(max,);
      // Another timeline or another location is outside the scope.
      expect(await selectNextGroupActor({ db, chatId: altChat, userMessage: "@Luna", },),).toBe(
        luna,
      );

      expect(await selectNextGroupActor({ db, chatId: farChat, userMessage: "@Luna", },),).toBe(
        luna,
      );
    } finally {
      await db.destroy();
    }
  });
});

const SELECTOR_PROVIDER = "turn-selector-classifier-test-provider";
const SELECTOR_MODEL = "turn-selector-classifier-test-model";

function selectorConfig(): Config {
  return {
    generation: {
      defaultProvider: SELECTOR_PROVIDER,
      defaultModels: { [SELECTOR_PROVIDER]: SELECTOR_MODEL, },
      modelRoles: {},
    },
    templates: { llm: { systemPrompts: {}, }, },
  } as unknown as Config;
}

async function seedAiSelectorGroup(
  db: Kysely<DB>,
  userId: string,
  extra?: { auto_advance?: number; max_turns?: number },
): Promise<{ chatId: string; luna: string; max: string }> {
  const chatId = uid();
  const luna = uid();
  const max = uid();
  const state = {
    currentTurn: 0,
    currentActorId: null,
    turnOrder: [luna, max,],
    strategy: TurnStrategy.AiSelector,
    isPaused: false,
    lastTurnCompletedAt: null,
    pendingRegeneration: null,
    currentSceneId: "main",
  };

  await insertChats(db, "AI Selector", userId, {
    id: chatId,
    type: ChatType.Group,
    turn_strategy: TurnStrategy.AiSelector,
    story_state: JSON.stringify(state,),
    ...extra,
  },);

  await insertActors(db, "Luna", {
    id: luna,
    actor_type: ActorType.Character,
    agent_type: AgentType.Ai,
  },);

  await insertActors(db, "Max", {
    id: max,
    actor_type: ActorType.Character,
    agent_type: AgentType.Ai,
  },);

  await insertChatParticipants(db, chatId, luna,);
  await insertChatParticipants(db, chatId, max,);
  return { chatId, luna, max, };
}

async function scriptClassifier(db: Kysely<DB>, reply: string,): Promise<void> {
  const mock = new MockLLMProvider();
  mock.setTaskReply("intent", reply,);
  unregisterProvider(SELECTOR_PROVIDER,);
  registerProvider(SELECTOR_PROVIDER, mock,);
  await insertModelRoleOverrides(
    db,
    SELECTOR_PROVIDER,
    SELECTOR_MODEL,
    { role: ModelRole.Auxiliary, } as never,
  );

  await insertModelRoleOverrides(
    db,
    SELECTOR_PROVIDER,
    SELECTOR_MODEL,
    { role: ModelRole.Classifier, } as never,
  );
}

describe("ai_selector turn strategy (classifier-backed selection)", () => {
  test("classifier pick B wins over round-robin A", async () => {
    const { db, userId, } = await seedUser();
    try {
      const { chatId, max, } = await seedAiSelectorGroup(db, userId,);
      await scriptClassifier(db, JSON.stringify({ actorId: max, beatType: "dialogue", },),);

      const selected = await selectNextGroupActor({
        db,
        chatId,
        config: selectorConfig(),
        userId,
      },);

      expect(selected,).toBe(max,);
    } finally {
      unregisterProvider(SELECTOR_PROVIDER,);
      await db.destroy();
    }
  });

  test("STOP verdict ends the round: null selection and zero cascade messages", async () => {
    const { db, userId, } = await seedUser();
    try {
      const { chatId, luna, } = await seedAiSelectorGroup(db, userId, {
        auto_advance: 1,
        max_turns: 3,
      },);

      await scriptClassifier(
        db,
        JSON.stringify({ actorId: TURN_SELECTION_STOP, beatType: "narration", },),
      );

      await insertMessages(db, chatId, luna, MessageRole.User, "Hello",);

      expect(await selectNextGroupActor({ db, chatId, config: selectorConfig(), userId, },),)
        .toBeNull();

      await triggerGroupCascade({
        database: db,
        config: selectorConfig(),
        chatId,
        userId,
        aiContent: "The party rests.",
        previousActorId: luna,
        depth: 0,
      },);

      const rows = await db
        .selectFrom("messages",)
        .select("id",)
        .where("chat_id", "=", chatId,)
        .execute();

      expect(rows.length,).toBe(1,);
    } finally {
      unregisterProvider(SELECTOR_PROVIDER,);
      await db.destroy();
    }
  });

  test("invalid label falls back to round-robin and logs refusal", async () => {
    const { db, userId, } = await seedUser();
    try {
      const { chatId, luna, } = await seedAiSelectorGroup(db, userId,);
      await scriptClassifier(db, JSON.stringify({ actorId: "ghost", beatType: "dialogue", },),);

      const { calls, restore, } = installFakeLogger();
      try {
        expect(await selectNextGroupActor({ db, chatId, config: selectorConfig(), userId, },),)
          .toBe(luna,);

        expect(
          calls.some((call,) => call.message.includes("ai_selector refused",)),
        ).toBe(true,);
      } finally {
        restore();
      }
    } finally {
      unregisterProvider(SELECTOR_PROVIDER,);
      await db.destroy();
    }
  });
});
