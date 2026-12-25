// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Loot roll dedupe-claim and mint leg. Shared by the loot POST route below
 * and the battle-end writeback in `src/rpg/service/battles.ts` — a service
 * leg, not route wiring, so it lives here instead of equipment.ts.
 */
import { Elysia, } from "elysia";
import { generateLoot, type LootTableEntry, } from "../../battle";
import { ItemsService, } from "../../story/items";
import { safeJsonStringify, uid, } from "../../utils";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { resolveActorAccess, } from "../actor-access";
import { internalError, jsonError, jsonResponse, requireUserId, } from "../http-utils";
import { HttpStatus, } from "../http-utils/status";
import { assertWorldOwner, } from "../rpg/crafting-station-instances";
import { log, } from "./log";
import type { HandlerOpts, } from "./types";

const VALID_ROLL_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Claim a loot-roll dedupe key before minting (duplicate_turn_key
 * precedent in the harness queue). The claim lives in world_event_log
 * under a `loot:<world>:<roll>` key with a unique constraint, so a
 * crash between claim and mint stays claimed and the retry is refused
 * instead of double-minting.
 * @param database db handle
 * @param roll world, destination, and client-supplied roll id
 * @returns true when this call claimed the key, false on repeat
 */
export async function claimLootRoll(
  database: HandlerOpts["database"],
  roll: { worldId: string; actorId?: string; locationId?: string; rollId: string },
): Promise<boolean> {
  const payloadResult = safeJsonStringify({ rollId: roll.rollId, },);
  const claimed = await database
    .insertInto("world_event_log",)
    .values({
      world_id: roll.worldId,
      event_type: "loot:rolled",
      subject_id: roll.actorId ?? roll.locationId ?? null,
      actor_id: roll.actorId ?? null,
      tick_index: 0,
      payload: payloadResult.ok ? payloadResult.value : "{}",
      dedupe_key: `loot:${roll.worldId}:${roll.rollId}`,
    },)
    .onConflict((oc,) => oc.column("dedupe_key",).doNothing())
    .returning("id",)
    .executeTakeFirst();

  return claimed !== undefined;
}

/**
 * Shared loot-mint leg for the POST route and the battle-end writeback.
 * Claims the roll key first, then persists through the same ItemsService
 * sinks, so a replay with the same key cannot double-mint.
 * @param database db handle
 * @param params rolled drops, destination world/actor/location and roll key
 * @returns HTTP response (200 on success, 409 on a repeated key)
 */
export async function persistRolledLoot(
  database: HandlerOpts["database"],
  params: {
    loot: ReturnType<typeof generateLoot>;
    worldId: string;
    actorId?: string;
    locationId?: string;
    rollId?: string;
  },
): Promise<Response> {
  const { loot, worldId, actorId, locationId, } = params;
  // One id per roll: a client-supplied rollId is honoured verbatim; an
  // absent one is generated with the same uid() generator the mint leg uses
  // for ids, so every entry of this roll shares one dedupe key even when
  // the caller never passed an id.
  const rollId = params.rollId ?? uid();

  try {
    // Claim + mint run in one transaction: a failed mint rolls the dedupe
    // claim back, so a retry with the same rollId can still mint instead of
    // being refused 409 forever.
    return await database.transaction().execute(async (trx,) => {
      const fresh = await claimLootRoll(trx, { worldId, actorId, locationId, rollId, },);
      if (!fresh) {
        return jsonError({ message: "duplicate rollId: loot already minted", status: HttpStatus.Conflict, },);
      }

      const items = new ItemsService(trx,);
      const worldItemIds: string[] = [];
      for (const drop of loot) {
        const id = actorId
          ? await items.giveToNpc(drop.itemId, actorId, worldId, drop.quantity,)
          : await items.placeInLocation(drop.itemId, locationId!, worldId, drop.quantity,);

        worldItemIds.push(id,);
      }

      return jsonResponse({ loot, worldItemIds, rollId, },);
    },);
  } catch (error) {
    return internalError(log(), "Failed to generate loot", error,);
  }
}

/**
 * Loot roll/mint route, mounted by equipmentRoutes.
 * @param opts handler options
 * @param prefix route prefix
 * @returns elysia instance serving the loot endpoint
 */
export function lootWritebackRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;
  return new Elysia({ name: "battle-loot-writeback", },)
    .post(
      `${prefix}/battle/equipment/loot`,
      async (ctx,) => {
        try {
          const body = ctx.body as {
            lootTable: LootTableEntry[];
            monsterLevel: number;
            worldId: string;
            actorId?: string;
            locationId?: string;
            rollId?: string;
          };

          const { lootTable, monsterLevel, worldId, actorId, locationId, rollId, } = body;
          const loot = generateLoot(lootTable, monsterLevel,);
          // Persistence path requires authentication and ownership proofs.
          // The non-persistence branch (no worldId, or no destination) needs
          // no guard — no row is written and the response is just the rolled
          // drops. BUG-battle-equipment-loot-no-auth-guard.
          if (!worldId || (!actorId && !locationId)) {
            return jsonResponse(loot,);
          }

          if (rollId !== undefined && (typeof rollId !== "string" || !VALID_ROLL_ID.test(rollId,))) {
            return jsonError("rollId must be 1-128 alphanumerics, - or _", HttpStatus.BadRequest,);
          }

          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const deny = await assertWorldOwner(database, userId, worldId,);
          if (deny) { return deny; }
          if (actorId) {
            const denyActor = await resolveActorAccess(database, actorId, userId,);
            if (denyActor) { return denyActor; }
          } else if (locationId) {
            const location = await database.selectFrom("locations",)
              .select("world_id",)
              .where("id", "=", locationId,)
              .executeTakeFirst();

            if (!location) {
              return jsonError("Location not found", HttpStatus.NotFound,);
            }

            if (location.world_id !== worldId) {
              return jsonError("Location does not belong to world", HttpStatus.BadRequest,);
            }
            // worldId was already verified to be owned by the caller via
            // `assertWorldOwner`; the location's world_id match enforces
            // that the caller cannot drop loot into a foreign world by
            // mismatching the two ids.
          }

          return await persistRolledLoot(database, {
            loot,
            worldId,
            actorId,
            locationId,
            rollId,
          },);
        } catch (error) {
          return internalError(log(), "Failed to generate loot", error,);
        }
      },
      {
        response: {
          200: SuccessResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
          500: ErrorResponse,
        },
        detail: {
          summary: "Generate loot from table",
          description:
            "Roll loot drops based on monster level and loot table; persists instances when worldId + destination given. rollId is optional: pass it to make repeat posts idempotent; when omitted a fresh id is generated per roll (shared by all entries of the roll) and returned in the response.",

          tags: ["Battle",],
        },
      },
    );
}
