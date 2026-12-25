// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat backgrounds — pure data helpers (assignment upsert, location auto-sync,
 * and background resolution). Shared between the route sub-plugins and external
 * consumers (`chats/extras.ts`, chat-backgrounds.test.ts).
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { uid, } from "../../utils";

/**
 * Upsert the chat's assigned background to `backgroundId` (one per chat).
 * @param database
 * @param chatId
 * @param backgroundId
 * @returns {Promise<void>}
 */
export async function setChatBackground(
  database: Kysely<DB>,
  chatId: string,
  backgroundId: string,
): Promise<void> {
  const existing = await database
    .selectFrom("chat_background_assignments",)
    .select("id",)
    .where("chat_id", "=", chatId,)
    .executeTakeFirst();

  if (existing) {
    await database
      .updateTable("chat_background_assignments",)
      .set({ background_id: backgroundId, },)
      .where("id", "=", existing.id,)
      .execute();
  } else {
    await database
      .insertInto("chat_background_assignments",)
      .values({ id: uid(), chat_id: chatId, background_id: backgroundId, },)
      .execute();
  }
}

/**
 * Insert a `static` catalog background pointing at a persisted asset and set
 * it as the chat's active background. Used when image generation opts into
 * using its first generated image as the chat background. The asset's
 * ownership is untouched — the catalog row only references it by id.
 * @param database
 * @param chatId
 * @param assetId
 * @returns The created background row id.
 */
export async function setAssetAsChatBackground({
  database,
  chatId,
  assetId,
}: {
  database: Kysely<DB>;
  chatId: string;
  assetId: string;
},): Promise<string> {
  const backgroundId = uid();
  await database
    .insertInto("chat_backgrounds",)
    .values({
      id: backgroundId,
      name: `Generated image ${assetId}`,
      type: "static",
      asset_id: assetId,
    },)
    .execute();

  await setChatBackground(database, chatId, backgroundId,);
  return backgroundId;
}

async function locationWorldId(database: Kysely<DB>, locationId: string,): Promise<string | null> {
  const row = await database
    .selectFrom("locations",)
    .select("world_id",)
    .where("id", "=", locationId,)
    .executeTakeFirst();

  return row?.world_id ?? null;
}

export type ChatBackgroundResolvedFrom = "location" | "world" | "global";

export async function resolveChatBackground(
  database: Kysely<DB>,
  locationId: string,
): Promise<
  ({
    id: string;
    name: string;
    priority: number;
    created_at: string;
    config: string | null;
    type: string;
    location_id: string | null;
    asset_id: string | null;
    world_id: string | null;
    resolved_from: ChatBackgroundResolvedFrom;
  }) | null
> {
  let match = await database
    .selectFrom("chat_backgrounds",)
    .selectAll()
    .where("location_id", "=", locationId,)
    .orderBy("priority", "asc",)
    .orderBy("created_at", "asc",)
    .executeTakeFirst();

  let resolved_from: ChatBackgroundResolvedFrom = "location";

  if (!match) {
    const worldId = await locationWorldId(database, locationId,);
    if (worldId) {
      // Dedicated world default: a world-scoped row with no location.
      match = await database
        .selectFrom("chat_backgrounds",)
        .selectAll()
        .where("world_id", "=", worldId,)
        .where("location_id", "is", null,)
        .orderBy("priority", "asc",)
        .orderBy("created_at", "asc",)
        .executeTakeFirst();

      if (match) {
        resolved_from = "world";
      }

      const worldLocs = await database
        .selectFrom("locations",)
        .select("id",)
        .where("world_id", "=", worldId,)
        .execute();

      const ids = worldLocs.map((r,) => r.id);
      if (!match && ids.length > 0) {
        match = await database
          .selectFrom("chat_backgrounds",)
          .selectAll()
          .where("location_id", "in", ids,)
          .orderBy("priority", "asc",)
          .orderBy("created_at", "asc",)
          .executeTakeFirst();

        resolved_from = "world";
      }
    }
  }

  if (!match) {
    match = await database
      .selectFrom("chat_backgrounds",)
      .selectAll()
      .where("location_id", "is", null,)
      .where("world_id", "is", null,)
      .orderBy("priority", "asc",)
      .orderBy("created_at", "asc",)
      .executeTakeFirst();

    resolved_from = "global";
  }

  if (!match) {
    match = await database
      .selectFrom("chat_backgrounds",)
      .selectAll()
      .orderBy("priority", "asc",)
      .orderBy("created_at", "asc",)
      .executeTakeFirst();

    resolved_from = "global";
  }

  if (!match) { return null; }
  return { ...match, resolved_from, };
}

/**
 * Auto-sync a chat's background after its location changes.
 *
 * Resolution (`resolveChatBackground`): highest-priority location match wins,
 * then the world default (`world_id` matching the location's world,
 * `location_id IS NULL`), then another location in the same world, then the
 * global scope (`location_id` and `world_id` both NULL), then any row. The
 * winning row replaces the chat's assignment (see `setChatBackground`).
 * @param database
 * @param chatId
 * @param locationId
 */
export async function autoSyncChatBackground(
  database: Kysely<DB>,
  chatId: string,
  locationId: string,
) {
  const resolved = await resolveChatBackground(database, locationId,);
  if (resolved) {
    await setChatBackground(database, chatId, resolved.id,);
  }

  return resolved;
}

/**
 * Load a chat's resolved background (assignment joined to catalog) or null.
 * @param database
 * @param chatId
 * @returns {Promise<{ id: string; name: string; priority: number; created_at: string; config: string | null; type: string; location_id: string | null; asset_id: string | null; } | null>}
 */
export async function getChatBackground(
  database: Kysely<DB>,
  chatId: string,
) {
  const row = await database
    .selectFrom("chat_background_assignments",)
    .innerJoin("chat_backgrounds", "chat_backgrounds.id", "chat_background_assignments.background_id",)
    .selectAll("chat_backgrounds",)
    .where("chat_background_assignments.chat_id", "=", chatId,)
    .executeTakeFirst();

  if (row) {
    const chat = await database
      .selectFrom("chats",)
      .select("current_location_id",)
      .where("id", "=", chatId,)
      .executeTakeFirst();

    const locId = chat?.current_location_id ?? null;
    let resolved_from: ChatBackgroundResolvedFrom = "global";
    if (locId && row.location_id === locId) {
      resolved_from = "location";
    } else if (row.location_id === null) {
      resolved_from = row.world_id ? "world" : "global";
    } else {
      resolved_from = "world";
    }

    return { ...row, resolved_from, };
  }

  const chat = await database
    .selectFrom("chats",)
    .select("current_location_id",)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  if (chat?.current_location_id) {
    return await resolveChatBackground(database, chat.current_location_id,);
  }

  return null;
}
