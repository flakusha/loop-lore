// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Placement request queue (075) — the world-owner review surface for
 * assistant place_item / give_item calls in review-queue worlds.
 *
 * The tool inserts a PENDING row here instead of creating a world_items
 * instance; approving a request creates the instance(s) through the existing
 * placement services (placeInLocation / giveToNpc) in the same transaction
 * that marks the request approved, so a service failure leaves nothing behind.
 */
import { sql, } from "kysely";
import { ItemPlacementKind, ItemPlacementStatus, } from "../../db/enums";
import { giveToNpc, placeInLocation, } from "./placement";
import type { ItemState, } from "./types";

/** Why a pending request can no longer be approved. */
export type PlacementStaleReason =
  | "definition_missing"
  | "definition_pending"
  | "location_missing"
  | "actor_left_chat";

/** Outcome of a resolve attempt against a request row. */
export type PlacementResolveOutcome =
  | { outcome: "approved"; requestId: string; instanceId: string }
  | { outcome: "already_approved"; requestId: string }
  | { outcome: "conflict_resolved"; requestId: string }
  | { outcome: "rejected"; requestId: string }
  | { outcome: "stale"; requestId: string; reason: PlacementStaleReason };

/** Input for a pending placement request written by a tool. */
export interface PlacementRequestInput {
  worldId: string;
  itemId: string;
  kind: ItemPlacementKind;
  locationId?: string | null;
  actorId?: string | null;
  quantity: number;
  hidden: boolean;
  chatId: string;
  requestedByRole: "user" | "assistant";
}

/**
 * Resolve an item reference (definition id, else exact name) to a definition
 * row scoped to the world. Never returns instances.
 * @param state
 * @param worldId
 * @param itemRef - definition id or exact item name
 * @returns the definition row, or null when unknown in this world
 */
export async function resolveItemDefinition(state: ItemState, worldId: string, itemRef: string,) {
  const byId = await state.db
    .selectFrom("items",)
    .selectAll()
    .where("id", "=", itemRef,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (byId) { return byId; }

  return state.db
    .selectFrom("items",)
    .selectAll()
    .where("name", "=", itemRef,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();
}

/**
 * Write a PENDING placement request. No instance is created here.
 * @param state
 * @param input
 * @returns the request id
 */
export async function createPlacementRequest(state: ItemState, input: PlacementRequestInput,): Promise<string> {
  const id = crypto.randomUUID();
  await state.db
    .insertInto("item_placement_requests",)
    .values({
      id,
      world_id: input.worldId,
      item_id: input.itemId,
      kind: input.kind,
      location_id: input.locationId ?? null,
      actor_id: input.actorId ?? null,
      quantity: input.quantity,
      hidden: input.hidden ? 1 : 0,
      chat_id: input.chatId,
      requested_by_role: input.requestedByRole,
      status: ItemPlacementStatus.Pending,
    },)
    .execute();

  return id;
}

/**
 * List PENDING placement requests of a world, oldest first.
 * @param state
 * @param worldId
 */
export async function listPendingPlacementRequests(state: ItemState, worldId: string,) {
  return state.db
    .selectFrom("item_placement_requests",)
    .selectAll()
    .where("world_id", "=", worldId,)
    .where("status", "=", ItemPlacementStatus.Pending,)
    .orderBy("created_at", "asc",)
    .execute();
}

/**
 * Approve a pending request: create the instance(s) through the placement
 * services and mark the request approved in ONE transaction. A service
 * failure rolls both back. Staleness is re-checked INSIDE the transaction so
 * a request whose premise changed since the tool wrote it (definition
 * deleted or sent back to review, location gone, give target left the chat)
 * refuses without creating an instance and without flipping the status.
 * @param state
 * @param worldId
 * @param requestId
 * @returns the resolve outcome, or null when the id is unknown/outside the world
 */
export async function approvePlacementRequest(
  state: ItemState,
  worldId: string,
  requestId: string,
): Promise<PlacementResolveOutcome | null> {
  const row = await state.db
    .selectFrom("item_placement_requests",)
    .selectAll()
    .where("id", "=", requestId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (!row) { return null; }

  if (row.status === ItemPlacementStatus.Approved) {
    return { outcome: "already_approved", requestId, };
  }

  if (row.status !== ItemPlacementStatus.Pending) {
    return { outcome: "conflict_resolved", requestId, };
  }

  return state.db.transaction().execute(async (trx,) => {
    const trxState: ItemState = { db: trx, };

    const definition = await trx
      .selectFrom("items",)
      .select(["id", "approved_at",],)
      .where("id", "=", row.item_id,)
      .where("world_id", "=", worldId,)
      .executeTakeFirst();

    if (!definition) {
      return { outcome: "stale", requestId, reason: "definition_missing", };
    }

    if (definition.approved_at === null) {
      return { outcome: "stale", requestId, reason: "definition_pending", };
    }

    if (row.kind === ItemPlacementKind.Location) {
      const location = await trx
        .selectFrom("locations",)
        .select("id",)
        .where("id", "=", row.location_id!,)
        .where("world_id", "=", worldId,)
        .executeTakeFirst();

      if (!location) {
        return { outcome: "stale", requestId, reason: "location_missing", };
      }
    } else {
      // give_item: the target must still be a participant of the chat the
      // request was written from — a departed actor is refused, never
      // silently given a carried row.
      const participant = await trx
        .selectFrom("chat_participants",)
        .select("chat_id",)
        .where("chat_id", "=", row.chat_id,)
        .where("actor_id", "=", row.actor_id!,)
        .executeTakeFirst();

      if (!participant) {
        return { outcome: "stale", requestId, reason: "actor_left_chat", };
      }
    }

    // Claim before any side effect: the first conditional UPDATE wins, so a
    // concurrent approval matches zero rows and never mints a second instance.
    const claim = await sql`
      update ${sql.table("item_placement_requests",)}
      set resolved_at = ${new Date().toISOString()}
      where ${sql.ref("id",)} = ${requestId}
        and ${sql.ref("world_id",)} = ${worldId}
        and ${sql.ref("status",)} = ${ItemPlacementStatus.Pending}
        and ${sql.ref("resolved_at",)} is null
    `.execute(trx,);

    if (Number(claim.numAffectedRows ?? 0,) !== 1) {
      return { outcome: "conflict_resolved", requestId, };
    }

    const instanceId = row.kind === ItemPlacementKind.Location
      ? await placeInLocation(trxState, row.item_id, row.location_id!, worldId, row.quantity, row.hidden === 1,)
      : await giveToNpc(trxState, row.item_id, row.actor_id!, worldId, row.quantity,);

    await trx
      .updateTable("item_placement_requests",)
      .set({ status: ItemPlacementStatus.Approved, },)
      .where("id", "=", requestId,)
      .where("status", "=", ItemPlacementStatus.Pending,)
      .execute();

    return { outcome: "approved", requestId, instanceId, };
  },);
}

/**
 * Reject a pending request. Creates nothing.
 * @param state
 * @param worldId
 * @param requestId
 * @returns the resolve outcome, or null when the id is unknown/outside the world
 */
export async function rejectPlacementRequest(
  state: ItemState,
  worldId: string,
  requestId: string,
): Promise<PlacementResolveOutcome | null> {
  const row = await state.db
    .selectFrom("item_placement_requests",)
    .selectAll()
    .where("id", "=", requestId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (!row) { return null; }

  if (row.status === ItemPlacementStatus.Rejected) {
    return { outcome: "rejected", requestId, };
  }

  if (row.status !== ItemPlacementStatus.Pending) {
    return { outcome: "conflict_resolved", requestId, };
  }

  await state.db
    .updateTable("item_placement_requests",)
    .set({
      status: ItemPlacementStatus.Rejected,
      resolved_at: new Date().toISOString(),
    },)
    .where("id", "=", requestId,)
    .where("status", "=", ItemPlacementStatus.Pending,)
    .execute();

  return { outcome: "rejected", requestId, };
}
