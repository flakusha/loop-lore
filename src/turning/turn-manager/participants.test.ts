// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { ActorType, AgentType, ChatType, } from "../../db/enums";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertLocations,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { fetchTurnParticipants, } from "./participants";
import type { TurnManagerHost, } from "./types";

describe("fetchTurnParticipants impersonation scope", () => {
  test("excludes impersonated actors in world+location+timeline; other scope stays eligible", async () => {
    createLogger({ level: "error", },);
    const { db, } = await createTestDb();
    try {
      const userId = uid();
      await insertUsers(db, `user-${userId}`, "Owner", { id: userId, } as never,);
      await insertActors(db, "Owner", {
        id: userId,
        actor_type: ActorType.User,
        agent_type: AgentType.None,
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

      const worldId = uid();
      await insertWorlds(db, userId, "Scope World", { id: worldId, },);
      const locId = uid();
      const farLocId = uid();
      await insertLocations(db, worldId, "Here", { id: locId, },);
      await insertLocations(db, worldId, "Far", { id: farLocId, },);

      const makeChat = async (
        timelineId: string,
        locationId: string,
      ): Promise<string> => {
        const id = uid();
        await insertChats(db, `Scope ${id}`, userId, {
          id,
          type: ChatType.Group,
          world_id: worldId,
          current_location_id: locationId,
          timeline_id: timelineId,
        },);

        await insertChatParticipants(db, id, luna,);
        await insertChatParticipants(db, id, max,);
        return id;
      };

      const here = await makeChat("prime", locId,);
      const altTimeline = await makeChat("alt", locId,);
      const farLocation = await makeChat("prime", farLocId,);

      const sibling = uid();
      await insertChats(db, "Sibling", userId, {
        id: sibling,
        type: ChatType.Group,
        world_id: worldId,
        current_location_id: locId,
        timeline_id: "prime",
      },);

      await insertChatParticipants(db, sibling, userId, { impersonate_actor_id: luna, },);

      const participantsFor = async (chatId: string,): Promise<string[]> => {
        const host: TurnManagerHost = { db, chatId, maxRegenerations: 0, state: null, };
        const participants = await fetchTurnParticipants(host, "group",);
        return participants.map((p,) => p.actorId).sort();
      };

      expect(await participantsFor(here,),).toEqual([max,],);
      expect(await participantsFor(altTimeline,),).toEqual([luna, max,].sort(),);
      expect(await participantsFor(farLocation,),).toEqual([luna, max,].sort(),);
    } finally {
      await db.destroy();
    }
  });
});
