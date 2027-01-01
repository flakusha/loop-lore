// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pending-definition review surface (074): the world owner's queue.
 *
 * - GET  /api/worlds/:worldId/items/pending        — list pending definitions
 * - POST /api/worlds/:worldId/items/:id/approve    — set approved_at (go live)
 *
 * Non-owners get 404 on the list (same guard as definition CRUD: they must
 * not learn the world exists) and 403 on approve. Rejecting a pending
 * definition is the existing DELETE definition route — no second path.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { ItemsService, } from "../../story/items";
import { can, } from "../../users/permissions";
import { HttpStatus, jsonError, jsonResponse, } from "../http-utils";

/**
 * List PENDING definitions in a world (world-owner/admin only).
 * @param database
 * @param worldId
 * @param userId
 * @param userRole
 * @returns {Promise<Response>} `{ data, total }`
 */
export async function handlePendingDefinitions(
  database: Kysely<DB>,
  worldId: string,
  userId: string | null,
  userRole: string | null,
) {
  const world = await database
    .selectFrom("worlds",)
    .select("owner_id",)
    .where("id", "=", worldId,)
    .executeTakeFirst();

  if (!world) {
    return jsonError({ message: "World not found", status: HttpStatus.NotFound, },);
  }

  const isOwner = world.owner_id === userId;
  if (!isOwner && !can(userRole, "world.edit_any",)) {
    return jsonError({ message: "World not found", status: HttpStatus.NotFound, },);
  }

  const items = new ItemsService(database,);
  const data = await items.listPendingDefinitions(worldId,);
  return jsonResponse({ data, total: data.length, },);
}

/**
 * Approve a pending definition (sets approved_at). 404 unknown/foreign, 403
 * non-owner, 200 `{ ok, id }`.
 * @param database
 * @param worldId
 * @param itemId
 * @param userId
 * @param userRole
 * @returns {Promise<Response>}
 */
export async function handleApproveDefinition(
  database: Kysely<DB>,
  worldId: string,
  itemId: string,
  userId: string | null,
  userRole: string | null,
) {
  const world = await database
    .selectFrom("worlds",)
    .select("owner_id",)
    .where("id", "=", worldId,)
    .executeTakeFirst();

  if (!world) {
    return jsonError({ message: "World not found", status: HttpStatus.NotFound, },);
  }

  const isOwner = world.owner_id === userId;
  if (!isOwner && !can(userRole, "world.edit_any",)) {
    return jsonError({ message: "Forbidden", status: HttpStatus.Forbidden, },);
  }

  const items = new ItemsService(database,);
  const approvedId = await items.approveDefinition(worldId, itemId,);
  if (!approvedId) {
    return jsonError({ message: "Item not found", status: HttpStatus.NotFound, },);
  }

  return jsonResponse({ ok: true, id: approvedId, },);
}
