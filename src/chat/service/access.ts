// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat access control and online-state (key mechanics) checks.
 *
 * Two layered helpers:
 *   - `checkChatAccess` — broad read/join/leave access: admin, any chat owner
 *     (chat_owners set), or any participant. Used by message-seen, exports,
 *     participant-management.
 *   - `checkChatSettingsAccess` — stricter authority required to mutate chat
 *     settings (mode, turnStrategy, worldId, gmConfig, name, pinned, paused,
 *     etc.) per `docs/spec/chat-privacy.md` §5.1.
 *     Passes for admin, any chat owner (chat_owners set) OR
 *     `role_in_chat = "gm"` (added by migration 007).
 *
 * Both helpers return the same `{ ok: true } | { ok: false, error }` shape so
 * callers can drop in the appropriate variant without changing control flow.
 */
import type { Kysely, } from "kysely";
import { ChatParticipantRole, ChatVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { can, } from "../../users/permissions";
import { isChatOwner, } from "./owners-core";
import type { ServiceError, } from "./types";

/**
 * Names of the top-level update params that are immutable once a chat is
 * online. Changing these requires migrating to a new chat bound to a different
 * template (see `migrateChat`).
 *
 * `gmConfig` is a mixed blob: its GM-execution sub-keys (assistantRole, type,
 * humanGM, escalationThreshold, llmConfig, actorModels, storyMode, gmGuidance)
 * stay immutable online, while its presentation/VN sub-keys (see
 * `GM_CONFIG_PRESENTATION_KEYS`) remain mutable. The online guard inspects the
 * `gmConfig` sub-keys individually rather than treating the whole object as a
 * single mechanic.
 *
 * Mirrors .plan/epics/epic-config-templates.md §3.1.
 */
export const KEY_MECHANIC_PARAMS = [
  "mode",
  "turnStrategy",
  "worldId",
  "gmConfig",
] as const;

export type KeyMechanicParam = (typeof KEY_MECHANIC_PARAMS)[number];

/**
 * `gmConfig` sub-keys that are presentation (display) state, mutable even once
 * a chat is online. Everything else inside `gmConfig` is a GM-execution
 * mechanic and remains immutable.
 */
export const GM_CONFIG_PRESENTATION_KEYS = [
  "renderingOverride",
  "visualNovel",
  "vnLayout",
  "vnTypewriter",
  "vnTypewriterSpeed",
  "vnTransition",
  "vnAutoAdvance",
  "vnChoicesEnabled",
  "vnImageScaling",
  "vnAutoAdvanceDelay",
  "vnDialogueBoxOpacity",
  "vnPortraitSize",
  "vnSplitRatio",
  "responseLengthPreset",
  "responseLengthCustom",
  "outputStyle",
  "carriageEnabled",
  // Per-chat assistant sampling override and content language: chat-level
  // behavior, not key mechanics, so they stay editable once the chat is online.
  "assistantTuning",
  "contentLanguage",
  // Per-chat provider/model pin (gm_config.provider/model): a selection,
  // mutable any time (including clearing back to Auto), like assistantTuning.
  "provider",
  "model",
  "modelId",
] as const;

/**
 * Read live chat/global moderation state for a user.
 *
 * Gives `chat/moderation.ts` teeth: ban/block rows in `moderation_actions`
 * (scope `global`, or scope `chat` bound to this chat) deny access until
 * revoked (`deleted_at`) or expired (`expires_at`). NSFW-scope rows belong
 * to the NSFW access_status machine and are ignored here.
 * @param database
 * @param chatId Chat scope for chat-bound rows.
 * @param userId `target_user_id` to match.
 * @returns "ban" | "block" when a live row exists, else null. Ban wins.
 */
export async function getModerationBlock(
  database: Kysely<DB>,
  chatId: string,
  userId: string,
): Promise<"ban" | "block" | null> {
  const now = new Date().toISOString();
  const rows = await database
    .selectFrom("moderation_actions",)
    .select(["action_type", "scope", "scope_id", "expires_at",],)
    .where("target_user_id", "=", userId,)
    .where("deleted_at", "is", null,)
    .execute();

  let blocked = false;
  for (const row of rows) {
    if (row.action_type !== "ban" && row.action_type !== "block") { continue; }
    if (row.scope !== "global" && !(row.scope === "chat" && row.scope_id === chatId)) { continue; }
    if (row.expires_at != null && row.expires_at <= now) { continue; }
    if (row.action_type === "ban") { return "ban"; }
    blocked = true;
  }

  return blocked ? "block" : null;
}

/**
 * @param {Kysely<DB>} database
 * @param {string} chatId
 * @param {string} userId
 * @param {string | null | undefined} userRole
 * @returns {Promise<{ ok: true; } | { ok: false; error: ServiceError; }>}
 */
export async function checkChatAccess(
  database: Kysely<DB>,
  chatId: string,
  userId: string | null,
  userRole: string | null | undefined,
): Promise<{ ok: true } | { ok: false; error: ServiceError }> {
  const chat = await database
    .selectFrom("chats",)
    .select(["created_by", "visibility",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  if (!chat) {
    return { ok: false, error: { code: "not_found", message: "Chat not found", }, };
  }

  if (can(userRole, "admin.chat",) || (userId && await isChatOwner(database, chatId, userId,))) {
    return { ok: true, };
  }

  // Participant + moderation first: a live ban/block denies even members of
  // a public chat (403). Outsiders fall through to the public branch below
  // so they keep getting `not_found` (no ban-state oracle for non-members).
  // Admins/creators bypassed above for moderation duties.
  if (userId !== null) {
    const participant = await database
      .selectFrom("chat_participants",)
      .select("actor_id",)
      .where("chat_id", "=", chatId,)
      .where("actor_id", "=", userId,)
      .executeTakeFirst();

    if (participant) {
      const block = await getModerationBlock(database, chatId, userId,);
      if (block === "ban") {
        return { ok: false, error: { code: "forbidden", message: "User is banned", }, };
      }

      if (block === "block") {
        return { ok: false, error: { code: "forbidden", message: "User is blocked", }, };
      }

      return { ok: true, };
    }
  }

  // Public chats are readable by any authenticated caller AND the synthetic
  // guest tier (userId null with a role granting `chat.join`). Members were
  // resolved above; anyone reaching this branch is a non-member stranger or
  // guest, so no moderation state leaks. Unlisted stays participant-only.
  if (
    chat.visibility === ChatVisibility.Public &&
    (userId !== null || can(userRole, "chat.join",))
  ) {
    return { ok: true, };
  }

  return { ok: false, error: { code: "not_found", message: "Chat not found", }, };
}

/**
 * Strict settings-access check. Per `docs/spec/chat-privacy.md` §5.1 only the
 * Master (chat creator) or a GM may change settings. The `gm` participant
 * role was added in migration 007 and grants settings-mutation authority
 * alongside the chat creator and `role_in_chat = "owner"`.
 *
 * Members/observers/guests are denied even when they pass `checkChatAccess`.
 * @param database
 * @param chatId
 * @param userId
 * @param userRole
 * @returns if settings-mutation is granted, else { ok: false, error }
 */
export async function checkChatSettingsAccess(
  database: Kysely<DB>,
  chatId: string,
  userId: string,
  userRole: string | null | undefined,
): Promise<{ ok: true } | { ok: false; error: ServiceError }> {
  if (can(userRole, "admin.chat",)) {
    return { ok: true, };
  }

  const chat = await database
    .selectFrom("chats",)
    .select("created_by",)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  if (!chat) {
    return { ok: false, error: { code: "not_found", message: "Chat not found", }, };
  }

  if (await isChatOwner(database, chatId, userId,)) {
    return { ok: true, };
  }

  const ownerParticipant = await database
    .selectFrom("chat_participants",)
    .select("actor_id",)
    .where("chat_id", "=", chatId,)
    .where("actor_id", "=", userId,)
    .where("role_in_chat", "=", "owner",)
    .executeTakeFirst();

  if (ownerParticipant) {
    return { ok: true, };
  }

  const gmParticipant = await database
    .selectFrom("chat_participants",)
    .select("actor_id",)
    .where("chat_id", "=", chatId,)
    .where("actor_id", "=", userId,)
    .where("role_in_chat", "=", ChatParticipantRole.Gm,)
    .executeTakeFirst();

  if (gmParticipant) {
    return { ok: true, };
  }

  return {
    ok: false,
    error: { code: "forbidden", message: "Only the chat creator, an Owner, or a GM can change settings", },
  };
}

/**
 * Determine whether a chat is "online" — i.e. has at least one confirmed
 * message. Before that it is a draft and key mechanics remain editable.
 * @param database
 * @param chatId
 * @returns void
 */
export async function isChatOnline(
  database: Kysely<DB>,
  chatId: string,
): Promise<boolean> {
  const row = await database
    .selectFrom("messages",)
    .select("id",)
    .where("chat_id", "=", chatId,)
    .where("status", "=", "confirmed",)
    .limit(1,)
    .executeTakeFirst();

  return row !== undefined;
}

// `reconcileModeratorGrants` (post-transfer moderator-grant reconciliation)
// now lives in `./access-moderation.ts` to keep this file under the 250L
// cap. Re-exported here for back-compat with consumers that still import
// from `./access`.
export { reconcileModeratorGrants, } from "./access-moderation";
