// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Server-side VN cast projection for the chat message read path.
 *
 * `chats.gm_config.cast` is a GM-maintained list of actor ids. Resolve it to
 * the chat's visible participants and their `character_avatars` emotion rows
 * so the VN renderer can stage more than the speaking character. This is the
 * server half of `SpriteRosterEntry` (src/frontend/vn/sprite-stage.ts): the
 * client only carries the fields through `toVnMessage`.
 *
 * Contract: never throws. An unreadable config, a removed participant or a
 * missing avatar row degrades to an absent/one-member cast, never to a failed
 * message page. Omitting `cast` restores the renderer's existing fallback.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { getChildLogger, } from "../../logger";
import { safeJsonParse, } from "../../utils";

/** One cast member, shaped to fit `SpriteRosterEntry` on the client. */
export interface VnCastMember {
  characterId: string;
  name: string;
  avatarAssetId?: string;
  emotionVariants?: Record<string, string>;
}

/** Options for {@link attachVnCast}. */
export interface AttachVnCastOpts {
  database: Kysely<DB>;
  chatId: string;
  /** Enriched message rows from the list route, annotated in place. */
  messages: Record<string, unknown>[];
}

/** Read the GM cast as a de-duplicated list of non-empty actor ids. */
function castIds(gmConfig: string | null,): string[] {
  if (!gmConfig) { return []; }
  const parsed = safeJsonParse<{ cast?: unknown }>(gmConfig,);
  if (!parsed.ok || !parsed.value || !Array.isArray(parsed.value.cast,)) { return []; }

  const ids = new Set<string>();
  for (const id of parsed.value.cast) {
    if (typeof id === "string" && id) { ids.add(id,); }
  }

  return [...ids,];
}

/** Build `{ emotion: assetId }` from one actor's avatar rows. */
function emotionVariants(
  rows: { actor_id: string; asset_id: string; tags: string }[],
  actorId: string,
): Record<string, string> {
  const variants: Record<string, string> = {};
  for (const row of rows) {
    if (row.actor_id !== actorId) { continue; }
    const parsed = safeJsonParse<Record<string, unknown>>(row.tags,);
    if (!parsed.ok || !parsed.value) { continue; }
    const emotion = parsed.value.emotion;
    if (typeof emotion !== "string" || !emotion || variants[emotion]) { continue; }
    variants[emotion] = row.asset_id;
  }

  return variants;
}

/**
 * Attach a participant-scoped VN cast to every row of a message page.
 *
 * The `chat_participants` join is the authorization boundary: an actor named
 * in `gm_config.cast` but not a member of this chat is never emitted. Base
 * portraits come from `actors.avatar_asset_id`; emotion variants come from
 * `character_avatars.tags.emotion` (keyed case-sensitively, the client
 * resolves case-insensitively).
 * @param opts - database, chat id and the rows to annotate
 * @returns {Promise<void>}
 */
export async function attachVnCast(opts: AttachVnCastOpts,): Promise<void> {
  const { database, chatId, messages, } = opts;
  for (const msg of messages) { delete msg.cast; }

  try {
    const chat = await database
      .selectFrom("chats",)
      .select("gm_config",)
      .where("id", "=", chatId,)
      .executeTakeFirst();

    const ids = castIds(chat?.gm_config ?? null,);
    if (ids.length === 0) { return; }

    const participants = await database
      .selectFrom("chat_participants",)
      .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
      .select(["actors.id", "actors.display_name", "actors.avatar_asset_id",],)
      .where("chat_participants.chat_id", "=", chatId,)
      .where("actors.id", "in", ids,)
      .execute();

    if (participants.length === 0) { return; }
    const byId = new Map(participants.map((p,) => [p.id, p,]),);

    const avatarRows = await database
      .selectFrom("character_avatars",)
      .select(["actor_id", "asset_id", "tags",],)
      .where("actor_id", "in", [...byId.keys(),],)
      .orderBy("sort_order",)
      .execute();

    // GM config order is stage order; a stale cast id is simply dropped.
    const cast: VnCastMember[] = [];
    for (const id of ids) {
      const actor = byId.get(id,);
      if (!actor) { continue; }
      const member: VnCastMember = { characterId: id, name: actor.display_name, };
      if (actor.avatar_asset_id) { member.avatarAssetId = actor.avatar_asset_id; }

      const variants = emotionVariants(avatarRows, id,);
      if (Object.keys(variants,).length > 0) { member.emotionVariants = variants; }
      cast.push(member,);
    }

    if (cast.length === 0) { return; }
    for (const msg of messages) { msg.cast = cast; }
  } catch (error) {
    // A cast is presentation state: it must never cost the reader their page.
    getChildLogger("chat/vn-cast",)?.warn("Failed to project VN cast", {
      chatId,
      error: error instanceof Error ? error.message : String(error,),
    },);
  }
}
