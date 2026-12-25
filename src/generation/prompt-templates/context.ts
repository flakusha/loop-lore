// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TemplateContext producer for the media prompt writers (image / video /
 * audio). One pure mapper from a chat-state snapshot to the canonical
 * {@link TemplateContext}, plus the DB loader the generation routes use to
 * assemble that snapshot.
 */
import type { Kysely, } from "kysely";
import { MessageRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import type { TemplateContext, } from "./types";

/** One chat message as the media context sees it. */
export interface MediaContextMessage {
  /** Speaker display name (actor display_name). */
  speaker?: string | null;
  /** Message role ("user" | "assistant" | "character" | "system"). */
  role?: string | null;
  content: string;
}

/** Plain chat-state snapshot the media prompt writers consume. */
export interface MediaContextSource {
  charName?: string | null;
  charDescription?: string | null;
  userName?: string | null;
  userDescription?: string | null;
  /** Current scene (location, time, weather, atmosphere). */
  sceneSummary?: string | null;
  /** Chat messages in chronological order. */
  messages?: readonly MediaContextMessage[];
  negativePrompt?: string | null;
  charPrefix?: string | null;
  extra?: Record<string, string>;
}

/** Max messages folded into one media context (the writer prompts are small). */
const MEDIA_CONTEXT_HISTORY_LIMIT = 10;

/**
 * Map a chat-state snapshot onto the canonical {@link TemplateContext}.
 * Pure: same snapshot in, same context out; every media writer shares it.
 * @param source - chat-state snapshot (all fields optional)
 * @returns the normalized template context
 */
export function buildMediaTemplateContext(source: MediaContextSource = {},): TemplateContext {
  const messages = (source.messages ?? []).filter((m,) => (m.content ?? "").trim().length > 0);
  const lines = messages.map((m,) => {
    const content = (m.content ?? "").trim();
    const speaker = (m.speaker ?? "").trim() ||
      (m.role === MessageRole.User
        ? (source.userName ?? "").trim() || "User"
        : (source.charName ?? "").trim() || "Character");

    return `${speaker}: ${content}`;
  },);

  const last = messages.length > 0 ? messages[messages.length - 1] : undefined;

  const context: TemplateContext = {
    charName: (source.charName ?? "").trim() || "Character",
    charDescription: (source.charDescription ?? "").trim(),
    userName: (source.userName ?? "").trim() || "User",
    userDescription: (source.userDescription ?? "").trim(),
    lastMessage: (last?.content ?? "").trim(),
    sceneSummary: (source.sceneSummary ?? "").trim(),
    chatHistory: lines.join("\n",),
  };

  const negativePrompt = (source.negativePrompt ?? "").trim();
  if (negativePrompt) { context.negativePrompt = negativePrompt; }
  const charPrefix = (source.charPrefix ?? "").trim();
  if (charPrefix) { context.charPrefix = charPrefix; }
  if (source.extra && Object.keys(source.extra,).length > 0) { context.extra = { ...source.extra, }; }

  return context;
}

/** Options for {@link loadMediaTemplateContext}. */
export interface MediaContextLoadOptions {
  /** Requesting user; their display name becomes `userName`. */
  userId?: string;
  /** Max messages folded into the history (default 10, capped 50). */
  historyLimit?: number;
}

/** The chat fields the scene summary reads. */
interface SceneChat {
  name: string;
  world_id: string | null;
  current_location_id: string | null;
}

/**
 * Scene line for the media context: location name/description plus its live
 * state (time, weather, atmosphere); the chat name when there is no location.
 * @param database - Kysely handle
 * @param chat - chat row fields
 * @returns the scene summary text
 */
async function loadSceneSummary(database: Kysely<DB>, chat: SceneChat,): Promise<string> {
  if (!chat.world_id || !chat.current_location_id) { return chat.name; }

  const location = await database.selectFrom("locations",)
    .select(["name", "description",],)
    .where("id", "=", chat.current_location_id,)
    .executeTakeFirst();

  const state = await database.selectFrom("location_states",)
    .select(["time_of_day", "weather", "atmosphere",],)
    .where("location_id", "=", chat.current_location_id,)
    .executeTakeFirst();

  const parts = [
    location?.name,
    location?.description,
    state?.time_of_day ? `Time: ${state.time_of_day}` : "",
    state?.weather ? `Weather: ${state.weather}` : "",
    state?.atmosphere ? `Atmosphere: ${state.atmosphere}` : "",
  ].filter(Boolean,);

  return parts.length > 0 ? parts.join(". ",) : chat.name;
}

/**
 * Load one chat's state (latest turns, scene, user) and map it through
 * {@link buildMediaTemplateContext}. Read-only and access-neutral: callers
 * authorize the chat before loading.
 * @param database - Kysely handle
 * @param chatId - chat to read
 * @param opts - requesting user and history limit
 * @returns the template context (empty defaults when the chat is missing)
 */
export async function loadMediaTemplateContext(
  database: Kysely<DB>,
  chatId: string,
  opts: MediaContextLoadOptions = {},
): Promise<TemplateContext> {
  const limit = Math.min(Math.max(1, opts.historyLimit ?? MEDIA_CONTEXT_HISTORY_LIMIT,), 50,);
  const chat = await database.selectFrom("chats",)
    .select(["name", "world_id", "current_location_id",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  if (!chat) { return buildMediaTemplateContext(); }

  const rows = await database.selectFrom("messages",)
    .innerJoin("actors", "actors.id", "messages.actor_id",)
    .select([
      "messages.role",
      "messages.content",
      "actors.display_name as speaker",
      "actors.description as actor_description",
    ],)
    .where("messages.chat_id", "=", chatId,)
    .where("messages.visibility", "=", "visible",)
    .orderBy("messages.created_at", "desc",)
    .limit(limit,)
    .execute();

  // Newest-first query for the LIMIT; the writers want chronological order.
  const messages = [...rows,].reverse();
  const character = [...messages,].reverse().find((m,) => m.role !== MessageRole.User && m.role !== MessageRole.System);

  const user = opts.userId
    ? await database.selectFrom("users",)
      .select(["display_name",],)
      .where("id", "=", opts.userId,)
      .executeTakeFirst()
    : undefined;

  return buildMediaTemplateContext({
    charName: character?.speaker,
    charDescription: character?.actor_description,
    userName: user?.display_name,
    sceneSummary: await loadSceneSummary(database, chat,),
    messages,
  },);
}
