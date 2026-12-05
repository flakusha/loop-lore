// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Server projection for the VN sprite cast.
 *
 * `chats.gm_config.cast` is a GM-maintained list of actor ids. Resolve it
 * against chat participants, attach each actor's `character_avatars.tags.emotion`
 * variants, and annotate the message rows the chat read path returns. Anyone
 * who can read the chat can see its participants; an id outside that set is
 * never emitted. The projection never throws: a stale cast, malformed config
 * or missing avatars leave `cast` absent so the client keeps its fallback.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { getChildLogger, } from "../logger";
import { safeJsonParse, } from "../utils";

/** One VN cast member as sent to the client. */
export interface VnCastEntry {
  characterId: string;
  name: string;
  avatarAssetId?: string;
  emotionVariants?: Record<string, string>;
}

/** Options for {@link attachVnCast}. */
export interface AttachVnCastOpts {
  database: Kysely<DB>;
  chatId: string;
  /** Chat message rows annotated in place. */
  messages: Record<string, unknown>[];
}

interface CastParticipant {
  id: string;
  display_name: string;
  avatar_asset_id: string | null;
}

/**
 * Build the participant-scoped cast for one chat.
 * @param database - Kysely handle.
 * @param chatId - Chat whose gm_config and participants are read.
 * @returns Cast entries in gm_config order; empty when none are eligible.
 */
async function projectChatCast(
  database: Kysely<DB>,
  chatId: string,
): Promise<VnCastEntry[]> {
  const chat = await database
    .selectFrom("chats",)
    .select("gm_config",)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  if (!chat?.gm_config) { return []; }

  const parsed = safeJsonParse<{ cast?: unknown }>(chat.gm_config,);
  if (!parsed.ok || !Array.isArray(parsed.value.cast,)) { return []; }

  const castIds = [
    ...new Set(parsed.value.cast.filter((id,): id is string => typeof id === "string" && id.length > 0),),
  ];

  if (castIds.length === 0) { return []; }

  const participants = await database
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .select(["actors.id", "actors.display_name", "actors.avatar_asset_id",],)
    .where("chat_participants.chat_id", "=", chatId,)
    .execute();

  const avatarRows = await database
    .selectFrom("character_avatars",)
    .select(["actor_id", "asset_id", "tags",],)
    .where("actor_id", "in", castIds,)
    .orderBy("sort_order", "asc",)
    .execute();

  const byId = new Map<string, CastParticipant>();
  const allowed = new Set(castIds,);
  for (const row of participants) {
    if (allowed.has(row.id,)) { byId.set(row.id, row,); }
  }

  const variants = new Map<string, Record<string, string>>();
  for (const row of avatarRows) {
    if (!byId.has(row.actor_id,)) { continue; }
    const tags = safeJsonParse<Record<string, unknown>>(row.tags,);
    if (!tags.ok || typeof tags.value.emotion !== "string" || !tags.value.emotion) { continue; }
    const map = variants.get(row.actor_id,) ?? {};
    map[tags.value.emotion] ??= row.asset_id;
    variants.set(row.actor_id, map,);
  }

  const cast: VnCastEntry[] = [];
  for (const id of castIds) {
    const participant = byId.get(id,);
    if (!participant) { continue; }
    const entry: VnCastEntry = { characterId: id, name: participant.display_name || id, };
    if (participant.avatar_asset_id) { entry.avatarAssetId = participant.avatar_asset_id; }
    const emotions = variants.get(id,);
    if (emotions && Object.keys(emotions,).length > 0) { entry.emotionVariants = emotions; }
    cast.push(entry,);
  }

  return cast;
}

/**
 * Annotate message rows with the chat's VN cast. Never throws: on any
 * failure the rows stay as they were.
 * @param opts - Database, chat id and rows to annotate in place.
 * @returns {Promise<void>}
 */
export async function attachVnCast(opts: AttachVnCastOpts,): Promise<void> {
  try {
    const cast = await projectChatCast(opts.database, opts.chatId,);
    if (cast.length === 0) { return; }

    for (const message of opts.messages) { message.cast = cast; }
  } catch (error) {
    getChildLogger("chat/vn-cast-projection",)?.warn("Failed to project VN cast", {
      chatId: opts.chatId,
      error: error instanceof Error ? error.message : String(error,),
    },);
  }
}
