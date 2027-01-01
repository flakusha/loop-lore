// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NPC Navigation route schemas.
 *
 * TypeBox body/query schemas for the NPC navigation routes
 * (`npc-navigation.ts`). Extracted to keep the route module under the 250L
 * ceiling.
 */

import { t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { MovementPattern, } from "../../rpg/npc-navigation";

export const stateQuery = t.Object({
  worldId: t.String(),
},);

const stateUpdates = t.Partial(
  t.Object({
    currentLocationId: t.Union([t.String(), t.Null(),],),
    targetLocationId: t.Union([t.String(), t.Null(),],),
    movementPattern: t.Enum(MovementPattern,),
    patrolRoute: t.Array(t.String(),),
    patrolIndex: t.Number(),
    wanderRadius: t.Number(),
    followTargetId: t.Union([t.String(), t.Null(),],),
    speed: t.Number(),
    metadata: t.Record(t.String(), t.Any(),),
  },),
);

export const updateStateBody = t.Object({
  worldId: t.String(),
  updates: stateUpdates,
},);

export const patternConfigSchema = t.Object({
  patrolRoute: t.Optional(t.Array(t.String(),),),
  wanderRadius: t.Optional(t.Number(),),
  followTargetId: t.Optional(t.String(),),
  speed: t.Optional(t.Number(),),
},);

export const patternBody = t.Object({
  worldId: t.String(),
  pattern: t.Enum(MovementPattern,),
  config: t.Optional(patternConfigSchema,),
},);

export const moveBody = t.Object({
  worldId: t.String(),
  targetLocationId: t.String(),
},);

/** Field-level rejection from {@link findInvalidPatternTarget}. */
export interface PatternTargetError {
  field: "config.patrolRoute" | "config.followTargetId";
  message: string;
}

/**
 * Validate a movement-pattern config against the world before persisting it.
 *
 * Fail closed: every patrol waypoint must be a location in `worldId`, and a
 * follow target must be another actor with movement state in `worldId` (the
 * same `npc_states` row the tick resolves). Unknown and cross-world ids are
 * rejected, never dropped.
 * @param database
 * @param actorId the NPC whose pattern is being set
 * @param worldId
 * @param config
 * @returns the first offending field, or null when the config is valid
 */
export async function findInvalidPatternTarget(
  database: Kysely<DB>,
  actorId: string,
  worldId: string,
  config?: { patrolRoute?: string[]; followTargetId?: string },
): Promise<PatternTargetError | null> {
  const patrolRoute = config?.patrolRoute;
  if (patrolRoute && patrolRoute.length > 0) {
    const known = await database
      .selectFrom("locations",)
      .select("id",)
      .where("world_id", "=", worldId,)
      .where("id", "in", patrolRoute,)
      .execute();

    const knownIds = new Set(known.map((row,) => row.id),);
    const unknown = patrolRoute.filter((id,) => !knownIds.has(id,));
    if (unknown.length > 0) {
      return {
        field: "config.patrolRoute",
        message: `not locations in this world: ${unknown.join(", ",)}`,
      };
    }
  }

  const followTargetId = config?.followTargetId;
  if (followTargetId !== undefined) {
    if (followTargetId === actorId) {
      return { field: "config.followTargetId", message: "an NPC cannot follow itself", };
    }

    const target = await database
      .selectFrom("npc_states",)
      .select("actor_id",)
      .where("actor_id", "=", followTargetId,)
      .where("world_id", "=", worldId,)
      .executeTakeFirst();

    if (!target) {
      return { field: "config.followTargetId", message: "not an actor in this world", };
    }
  }

  return null;
}
