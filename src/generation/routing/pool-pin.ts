// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { jsonParseOr, } from "../../utils";

/** A per-chat provider/model pin read from `chats.gm_config`. */
export interface ChatPin {
  provider?: string;
  model?: string;
}

/**
 * Parse a per-chat pin from a `chats.gm_config` blob (JSON string or
 * object). There is no `chats.settings` column; `gm_config` is the
 * per-chat JSON blob (assistantTuning already lives there).
 * Only `provider`/`model` (alias `modelId`) string keys count; anything else
 * is not a pin.
 * @param settings - raw `chats.gm_config` value
 * @returns the pin, possibly empty
 */
export function parseChatPin(settings: unknown,): ChatPin {
  let value: unknown = settings;
  if (typeof settings === "string") {
    value = jsonParseOr<unknown>(settings, undefined,);
  }

  if (!value || typeof value !== "object") { return {}; }
  const record = value as Record<string, unknown>;
  const provider = typeof record.provider === "string" && record.provider ? record.provider : undefined;
  const modelRaw = record.model ?? record.modelId;
  const model = typeof modelRaw === "string" && modelRaw ? modelRaw : undefined;
  return { provider, model, };
}

/**
 * Read the per-chat pin for one chat, or an empty pin when unset.
 * @param db - database handle
 * @param chatId - chat id
 * @returns the pin, possibly empty
 */
export async function readChatPin(db: Kysely<DB>, chatId: string,): Promise<ChatPin> {
  const row = await db.selectFrom("chats",).select(["gm_config",],).where("id", "=", chatId,).executeTakeFirst();
  return parseChatPin(row?.gm_config,);
}

/**
 * Read the per-actor pin for one actor (`actors.settings` provider/model
 * keys, same shape as the chat pin), or an empty pin when unset. Used by
 * the group cascade so each participant routes by its own pin (Slice 10).
 * @param db - database handle
 * @param actorId - actor id
 * @returns the pin, possibly empty
 */
export async function readActorPin(db: Kysely<DB>, actorId: string,): Promise<ChatPin> {
  const row = await db.selectFrom("actors",).select(["settings",],).where("id", "=", actorId,).executeTakeFirst();
  return parseChatPin(row?.settings,);
}
