// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Scheduler dispatch target: actor-level autonomous turns.
 *
 * Selects LLM-controlled actors participating in chats bound to the world and
 * runs a bounded tool-capable autonomous loop. Actor-level (not NPC-only).
 *
 * Global/chat pause is enforced by runAutonomousActorToolLoop.
 */
import type { Config, } from "../../config/schema";
import { runAutonomousActorToolLoop, } from "../../generation/auto-gen/actor-turn-driver";
import type { AutonomyDispatch, AutonomyDispatchContext, AutonomyDispatchResult, } from "../scheduler/types";

export function buildActorAutonomyDispatch(config: Config, maxActors = 1,): AutonomyDispatch {
  return {
    name: "actor_autonomy",
    run: async (ctx: AutonomyDispatchContext,): Promise<AutonomyDispatchResult> => {
      // Global pause is also checked inside the driver; skip early when possible.
      // Chat pause is checked per chat by the driver.
      const rows = await ctx.db
        .selectFrom("chat_participants as cp",)
        .innerJoin("actors as a", "a.id", "cp.actor_id",)
        .innerJoin("chats as c", "c.id", "cp.chat_id",)
        .select((
          eb,
        ) => [
          eb.ref("cp.chat_id",).as("chatId",),
          eb.ref("cp.actor_id",).as("actorId",),
          eb.ref("c.created_by",).as("userId",),
        ])
        .where("c.world_id", "=", ctx.worldId,)
        .where("a.agent_type", "=", "ai",)
        .orderBy("cp.joined_at", "asc",)
        .limit(maxActors,)
        .execute();

      let dispatched = 0;
      for (const row of rows) {
        const result = await runAutonomousActorToolLoop(ctx.db, config, {
          chatId: row.chatId,
          actorId: row.actorId,
          userId: row.userId,
          userMessage: "Autonomous world tick: take one safe in-world action if useful.",
          maxRounds: 2,
        },);

        if (result.ok) { dispatched += 1; }
      }

      if (dispatched === 0) { return { skipped: "no_actor_autonomy_candidate", }; }
      return { dispatched, };
    },
  };
}
