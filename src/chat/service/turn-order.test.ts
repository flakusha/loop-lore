// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  ActorType,
  AgentType,
  ChatType,
  MessageRole,
  MessageStatus,
  MessageVisibility,
  TurnStrategy,
} from "../../db/enums";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertLocations,
  insertMessages,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { resolveGroupTurnOrder, } from "./turn-order";

describe("resolveGroupTurnOrder", () => {
  test("omits impersonated and muted actors from the indicator", async () => {
    createLogger({ level: "error", },);
    const { db, sqlite, } = await createTestDb();
    try {
      const userId = "user-order";
      const chatId = "chat-order";

      await db
        .insertInto("users",)
        .values({
          id: userId,
          username: "orderer",
          display_name: "Orderer",
          role: "solo",
          status: "active",
          settings: "{}",
        },)
        .execute();

      const actor = (id: string, actorType: string, agentType: string,) => ({
        id,
        actor_type: actorType,
        display_name: id,
        owner_id: userId,
        agent_type: agentType,
        settings: "{}",
        import_spec: "raw",
        data_source_format: "json",
        data_raw: null,
      });

      await db
        .insertInto("actors",)
        .values([
          actor(userId, "user", "none",),
          actor("actor-alice", "character", "ai",),
          actor("actor-bob", "character", "ai",),
          actor("actor-carol", "character", "ai",),
        ] as never,)
        .execute();

      await db
        .insertInto("chats",)
        .values({
          id: chatId,
          name: "Order Chat",
          type: "group",
          mode: "group",
          turn_strategy: TurnStrategy.RoundRobin,
          created_by: userId,
        } as never,)
        .execute();

      await db
        .insertInto("chat_participants",)
        .values([
          {
            chat_id: chatId,
            actor_id: userId,
            role_in_chat: "owner",
            talkativity: 5,
            impersonate_actor_id: "actor-bob",
          },
          { chat_id: chatId, actor_id: "actor-alice", role_in_chat: "member", talkativity: 5, },
          { chat_id: chatId, actor_id: "actor-bob", role_in_chat: "member", talkativity: 5, },
          {
            chat_id: chatId,
            actor_id: "actor-carol",
            role_in_chat: "member",
            talkativity: 5,
            muted_until: new Date(Date.now() + 60_000,).toISOString(),
          },
        ] as never,)
        .execute();

      // Bob is the latest speaker; the buggy indicator names the muted Carol next.
      await insertMessages(db, chatId, "actor-bob", MessageRole.User, "latest", {
        status: MessageStatus.Confirmed,
        visibility: MessageVisibility.Visible,
      },);

      const out = await resolveGroupTurnOrder(db, chatId,);

      expect(out?.currentActorId,).toBe("actor-bob",);
      expect(out?.order.map((slot,) => slot.actor_id),).toEqual(["actor-alice",],);
      expect(out?.nextActorId,).toBe("actor-alice",);
      expect(out?.order[0]?.isNext,).toBe(true,);
    } finally {
      sqlite.close();
    }
  });

  test("sibling-chat impersonation scope and effective current speaker", async () => {
    createLogger({ level: "error", },);
    const { db, sqlite, } = await createTestDb();
    try {
      const userId = uid();
      await insertUsers(db, `user-${userId}`, "Owner", { id: userId, } as never,);
      const addActor = async (id: string, actorType: ActorType, agentType: AgentType,) => {
        await insertActors(db, id, { id, actor_type: actorType, agent_type: agentType, },);
      };

      await addActor(userId, ActorType.User, AgentType.None,);
      const luna = uid();
      const max = uid();
      await addActor(luna, ActorType.Character, AgentType.Ai,);
      await addActor(max, ActorType.Character, AgentType.Ai,);

      const worldId = uid();
      await insertWorlds(db, userId, "Order World", { id: worldId, },);
      const locId = uid();
      const farLocId = uid();
      await insertLocations(db, worldId, "Here", { id: locId, },);
      await insertLocations(db, worldId, "Far", { id: farLocId, },);

      const makeChat = async (timelineId: string, locationId: string,): Promise<string> => {
        const id = uid();
        await insertChats(db, `Order ${id}`, userId, {
          id,
          type: ChatType.Group,
          turn_strategy: TurnStrategy.RoundRobin,
          world_id: worldId,
          current_location_id: locationId,
          timeline_id: timelineId,
        },);

        await insertChatParticipants(db, id, luna,);
        await insertChatParticipants(db, id, max,);
        return id;
      };

      const current = await makeChat("prime", locId,);
      const alt = await makeChat("alt", locId,);
      const far = await makeChat("prime", farLocId,);

      const sibling = uid();
      await insertChats(db, "Sibling", userId, {
        id: sibling,
        type: ChatType.Group,
        world_id: worldId,
        current_location_id: locId,
        timeline_id: "prime",
      },);

      await insertChatParticipants(db, sibling, userId, { impersonate_actor_id: luna, },);

      const currentOut = await resolveGroupTurnOrder(db, current,);
      expect(currentOut?.order.map((slot,) => slot.actor_id),).toEqual([max,],);
      expect((await resolveGroupTurnOrder(db, alt,))?.order.map((slot,) => slot.actor_id).sort(),)
        .toEqual([luna, max,].sort(),);

      expect((await resolveGroupTurnOrder(db, far,))?.order.map((slot,) => slot.actor_id).sort(),)
        .toEqual([luna, max,].sort(),);

      // A real-user message authored while impersonating reports the
      // impersonated character as the effective current speaker.
      const mappingChat = uid();
      await insertChats(db, "Mapping", userId, {
        id: mappingChat,
        type: ChatType.Group,
        turn_strategy: TurnStrategy.RoundRobin,
      },);

      await insertChatParticipants(db, mappingChat, userId, { impersonate_actor_id: luna, },);
      await insertChatParticipants(db, mappingChat, luna,);
      await insertChatParticipants(db, mappingChat, max,);
      await insertMessages(db, mappingChat, userId, MessageRole.User, "spoken as Luna",);
      expect((await resolveGroupTurnOrder(db, mappingChat,))?.currentActorId,).toBe(luna,);
    } finally {
      sqlite.close();
    }
  });
});
