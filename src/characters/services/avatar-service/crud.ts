// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { linkAsset, unlinkAsset, } from "../../../assets/service";
import { AssetLinkEntity, } from "../../../db/enums-content";
import type { DB, } from "../../../db/schema";
import { withTransaction, } from "../../../db/transaction";
import { jsonParseOr, jsonStringifyOr, } from "../../../utils";
import type { Avatar, CreateAvatarOpts, UpdateAvatarOpts, } from "./types";

/**
 * Convert database row to Avatar object
 * @param row
 * @param row.id
 * @param row.actor_id
 * @param row.asset_id
 * @param row.label
 * @param row.tags
 * @param row.is_primary
 * @param row.sort_order
 * @param row.outfit_id
 * @param row.created_at
 * @param row.updated_at
 * @returns void
 */
export function rowToAvatar(row: {
  id: string;
  actor_id: string;
  asset_id: string;
  label: string;
  tags: string;
  is_primary: number;
  sort_order: number;
  outfit_id?: string | null;
  created_at: string;
  updated_at: string;
},): Avatar {
  return {
    id: row.id,
    actorId: row.actor_id,
    assetId: row.asset_id,
    label: row.label,
    tags: jsonParseOr(row.tags, {},),
    isPrimary: row.is_primary === 1,
    sortOrder: row.sort_order,
    outfitId: row.outfit_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Get all avatars for a character
 * @param db
 * @param actorId
 * @returns void
 */
export async function getAvatars(db: Kysely<DB>, actorId: string,): Promise<Avatar[]> {
  const rows = await db
    .selectFrom("character_avatars",)
    .where("actor_id", "=", actorId,)
    .orderBy("sort_order", "asc",)
    .selectAll()
    .execute();

  return Array.from(rows, (row,) => rowToAvatar(row,),);
}

/**
 * Get a specific avatar by ID
 * @param db
 * @param avatarId
 * @returns void
 */
export async function getAvatar(db: Kysely<DB>, avatarId: string,): Promise<Avatar | undefined> {
  const row = await db
    .selectFrom("character_avatars",)
    .where("id", "=", avatarId,)
    .selectAll()
    .executeTakeFirst();

  return row ? rowToAvatar(row,) : undefined;
}

/**
 * Create a new avatar
 * @param db
 * @param opts
 * @returns void
 */
export async function createAvatar(db: Kysely<DB>, opts: CreateAvatarOpts,): Promise<string> {
  const id = randomUUID();
  const now = new Date().toISOString();

  // One transaction: the primary-flag reset, the row and the asset link land
  // together. A failed link would otherwise leave the row orphaned and the
  // other avatars of the actor without a primary.
  return await withTransaction(db, async (trx,) => {
    // If setting as primary, unset other primaries
    if (opts.isPrimary) {
      await trx
        .updateTable("character_avatars",)
        .set({ is_primary: 0, },)
        .where("actor_id", "=", opts.actorId,)
        .execute();
    }

    await trx
      .insertInto("character_avatars",)
      .values({
        id,
        actor_id: opts.actorId,
        asset_id: opts.assetId,
        label: opts.label,
        tags: jsonStringifyOr(opts.tags ?? {},),
        is_primary: opts.isPrimary ? 1 : 0,
        sort_order: opts.sortOrder ?? 0,
        outfit_id: opts.outfitId ?? null,
        created_at: now,
        updated_at: now,
      },)
      .execute();

    // Link avatar asset to character actor for gallery visibility
    await linkAsset({
      database: trx,
      assetId: opts.assetId,
      link: {
        entityType: AssetLinkEntity.Actor,
        entityId: opts.actorId,
        label: opts.isPrimary ? "avatar-primary" : "avatar",
      },
    },);

    return id;
  },);
}

/**
 * Update an avatar
 * @param db
 * @param avatarId
 * @param opts
 * @returns void
 * @throws {Error}
 */
export async function updateAvatar(
  db: Kysely<DB>,
  avatarId: string,
  opts: UpdateAvatarOpts,
): Promise<void> {
  // One transaction: the primary-flag reset and the row update land
  // together. A failed update would otherwise leave the other avatars of
  // the actor without a primary.
  await withTransaction(db, async (trx,) => {
    const existing = await getAvatar(trx, avatarId,);
    if (!existing) {
      throw new Error(`Avatar ${avatarId} not found`,);
    }

    const now = new Date().toISOString();
    const updateData: Record<string, unknown> = {
      updated_at: now,
    };

    if (opts.label !== undefined) {
      updateData.label = opts.label;
    }

    if (opts.tags !== undefined) {
      updateData.tags = jsonStringifyOr(opts.tags,);
    }

    if (opts.isPrimary !== undefined) {
      if (opts.isPrimary) {
        // Unset other primaries
        await trx
          .updateTable("character_avatars",)
          .set({ is_primary: 0, },)
          .where("actor_id", "=", existing.actorId,)
          .execute();
      }

      updateData.is_primary = opts.isPrimary ? 1 : 0;
    }

    if (opts.sortOrder !== undefined) {
      updateData.sort_order = opts.sortOrder;
    }

    if (opts.outfitId !== undefined) {
      updateData.outfit_id = opts.outfitId;
    }

    await trx
      .updateTable("character_avatars",)
      .set(updateData,)
      .where("id", "=", avatarId,)
      .execute();
  },);
}

/**
 * Delete an avatar
 * @param db
 * @param avatarId
 * @returns {Promise<void>}
 */
export async function deleteAvatar(db: Kysely<DB>, avatarId: string,): Promise<void> {
  // One transaction: the row and its asset link are removed together. A
  // failed unlink would otherwise leave the gallery pointing at a deleted
  // avatar.
  await withTransaction(db, async (trx,) => {
    const existing = await getAvatar(trx, avatarId,);
    await trx
      .deleteFrom("character_avatars",)
      .where("id", "=", avatarId,)
      .execute();

    // Unlink the avatar's asset from its character actor so the gallery's
    // entity filter no longer surfaces it. The asset itself is preserved.
    if (existing) {
      await unlinkAsset({
        database: trx,
        assetId: existing.assetId,
        entityType: AssetLinkEntity.Actor,
        entityId: existing.actorId,
      },);
    }
  },);
}
