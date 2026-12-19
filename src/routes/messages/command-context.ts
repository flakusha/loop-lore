// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat-context helpers shared by the slash-command dispatch and the GM
 * natural-language tool-execution path.
 */

import type { Kysely, } from "kysely";
import type { CommandContext, } from "../../assistant/commands/registry";
import { loadBranch, walkMessagePath, } from "../../chat/service/branch-helpers";
import type { Config, } from "../../config/schema";
import {
  assertChatKeyAvailable,
  encryptMessageContent,
  getSmk,
  isEncryptionEnabled,
} from "../../crypto";
import {
  ChatParticipantRole,
  type ContentEncoding,
  MessageContentFormat,
  MessageContentType,
  MessageRole,
  MessageStatus,
} from "../../db/enums";
import type { DB, } from "../../db/schema";
import { findValidCheckpoint, SUMMARY_CHECKPOINT_METADATA_KEY, } from "../../generation/summary-checkpoint";
import { indexMessageSearchTokens, } from "../../search";
import { resolveUserRole, } from "../../users/roles";
import { toErrorMessage, uid, } from "../../utils";

/**
 * Persist a command system message into the chat, honoring message
 * encryption when enabled. Shared by the slash-command dispatch path and
 * the GM natural-language tool-execution path.
 * @param database - Kysely instance
 * @param config - Application config
 * @param chatId - Target chat
 * @param actorId - Actor attributed with the system message
 * @param text - System message text
 * @param untrusted - Store as `tool_result` so prompt history excludes it
 * @throws {Error} When the message insert fails
 */
export async function insertCommandSystemMessage(
  database: Kysely<DB>,
  config: Config,
  chatId: string,
  actorId: string,
  text: string,
  untrusted = false,
): Promise<void> {
  const sysMsgId = uid();
  let sysStoredContent = text;
  const sysContentEncoding = "identity";
  let sysKeyId: string | null = null;

  await assertChatKeyAvailable(database, chatId,);
  if (isEncryptionEnabled()) {
    const smk = getSmk()!;
    const enc = await encryptMessageContent({
      database,
      chatId,
      actorId,
      plaintext: text,
      smk,
      pipeline: {
        threshold: config.encryption.compressThreshold,
        algorithm: config.encryption.compressAlgorithm,
      },
    },);

    sysStoredContent = enc.storedContent;
    sysKeyId = enc.keyId;
  }

  await database
    .insertInto("messages",)
    .values({
      id: sysMsgId,
      chat_id: chatId,
      actor_id: actorId,

      role: MessageRole.System,
      content: sysStoredContent,
      key_id: sysKeyId,

      content_format: MessageContentFormat.Markdown,

      content_type: untrusted ? MessageContentType.ToolResult : MessageContentType.Text,
      content_encoding: sysContentEncoding as ContentEncoding,
      status: MessageStatus.Confirmed,
      visibility: "visible",
    },)
    .execute();

  // The row carries no plaintext mirror: index blind tokens for the token
  // tier (no-op unless ENABLE_TOKEN_INDEXING=1; fail-open).
  await indexMessageSearchTokens(database, {
    messageId: sysMsgId,
    chatId,
    plaintext: text,
    keyId: sysKeyId,
  },);
}

/** Chat row shape shared by the command-context helpers. */
export interface CommandChatRow {
  id: string;
  mode: string | null;
  type: string | null;
  gm_config: string | null;
  world_id: string | null;
  /** Active branch — scopes summary checkpoints to the displayed branch. */
  active_branch_id?: string | null;
}

/**
 * Build the `activeChat` field of a {@link CommandContext} from a chat row.
 * @param chatRecord - The chat row if any
 * @returns the command context's chat descriptor, or undefined when no row exists
 */
export function commandActiveChat(
  chatRecord: CommandChatRow | undefined,
): CommandContext["activeChat"] {
  if (!chatRecord) { return undefined; }
  return {
    id: chatRecord.id,
    mode: chatRecord.mode ?? undefined,
    type: chatRecord.type ?? undefined,
    worldId: chatRecord.world_id ?? undefined,
  };
}

/** The context reads every command execution path needs. */
export interface FetchedChatContext {
  chat: CommandChatRow | undefined;
  role: ChatParticipantRole;
  userRole: string | null;
  currentCharacter: CommandContext["currentCharacter"];
}

/**
 * Fetch the chat row, the actor's participant role, and the actor's site role
 * concurrently — the reads every command execution path (slash dispatch and GM
 * tool execution) needs before deciding authority. Rejections degrade to
 * undefined/null, matching the fail-open contract of the GM path. `role` is the
 * chat-participant tier (command gating); `userRole` is the `users.role` site
 * role the shared world-access helpers consume, read from the database rather
 * than from the caller so it cannot be forged.
 * @param database - Kysely instance
 * @param chatId - Target chat
 * @param actorId - Acting actor id
 * @returns the chat row, the actor's chat role, and the actor's site role
 */
export async function fetchChatAndRole(
  database: Kysely<DB>,
  chatId: string,
  actorId: string,
): Promise<FetchedChatContext> {
  const settled = await Promise.allSettled([
    // Impersonation lives on the participant row: the actor the caller is
    // playing in this chat becomes the context's `currentCharacter`.
    database
      .selectFrom("chat_participants",)
      .leftJoin("actors", "actors.id", "chat_participants.impersonate_actor_id",)
      .select([
        "chat_participants.role_in_chat",
        "chat_participants.impersonate_actor_id",
        "actors.display_name as impersonate_display_name",
      ],)
      .where("chat_participants.chat_id", "=", chatId,)
      .where("chat_participants.actor_id", "=", actorId,)
      .executeTakeFirst(),
    database
      .selectFrom("chats",)
      .select(["id", "mode", "type", "gm_config", "world_id", "active_branch_id",],)
      .where("id", "=", chatId,)
      .executeTakeFirst(),
    resolveUserRole(database, actorId,),
  ],);

  const participant = settled[0]?.status === "fulfilled" ? settled[0].value : undefined;
  const chat = settled[1]?.status === "fulfilled" ? settled[1].value : undefined;
  // Fail closed: an unreadable site role stays null, which `can()` denies.
  const userRole = settled[2]?.status === "fulfilled" ? settled[2].value : null;
  // The participant's impersonated actor is the command context's
  // `currentCharacter` — commands like /inventory and /item-pickup default to it.
  const currentCharacter = participant?.impersonate_actor_id
    ? {
      id: participant.impersonate_actor_id,
      name: participant.impersonate_display_name ?? participant.impersonate_actor_id,
    }
    : undefined;

  return { chat, role: participant?.role_in_chat ?? ChatParticipantRole.Member, userRole, currentCharacter, };
}

/** The chat context plus recent history, fetched once per dispatch. */
export interface DispatchContext {
  chat: CommandChatRow | undefined;
  role: ChatParticipantRole;
  userRole: string | null;
  currentCharacter: CommandContext["currentCharacter"];
  /** Recent messages in chronological order (oldest first). */
  messages: NonNullable<CommandContext["messages"]>;
  /**
   * Summary text of the latest valid summary checkpoint on the active
   * branch, when one is stamped on the fetched window (Pyre #6). Undefined
   * when no checkpoint applies — {{summary}} renders empty.
   */
  summary?: string;
}

/**
 * Resolve the `{{summary}}` checkpoint for one dispatch by validating against
 * the SAME root-to-tip branch walk the stamper hashed (the assembled prompt),
 * never a bounded window: a checkpoint whose anchor sits older than the
 * fetched 50-row window is still honored (branch-prefix hashes only match
 * over the full walk). Branched chats walk from the active branch's tip;
 * legacy unbranched chats walk the parent chain from the newest row.
 *
 * Cost: one cheap LIKE probe exits early when the chat has no checkpoint at
 * all; otherwise `walkMessagePath` (bounded at maxDepth 1000) plus two
 * set-based queries. The per-dispatch walk is the price of matching the
 * stamper's hash — see FIXED-summary-window note; a cached walk is the
 * obvious follow-up if it ever shows on a profile.
 * @param database - Kysely instance
 * @param chatId - Target chat
 * @param branchId - The chat's active branch, when set
 * @returns the newest valid checkpoint summary, or undefined
 */
async function dispatchCheckpointSummary(
  database: Kysely<DB>,
  chatId: string,
  branchId: string | null | undefined,
): Promise<string | undefined> {
  const probe = await database
    .selectFrom("messages",)
    .select(["id",],)
    .where("chat_id", "=", chatId,)
    .where("metadata", "like", `%${SUMMARY_CHECKPOINT_METADATA_KEY}%`,)
    .executeTakeFirst();

  if (!probe) { return undefined; }

  let tipId: string | null;
  if (branchId) {
    const branch = await loadBranch(database, chatId, branchId,);
    if (!branch) { return undefined; }
    tipId = branch.parent_message_id;
  } else {
    const newest = await database
      .selectFrom("messages",)
      .select(["id",],)
      .where("chat_id", "=", chatId,)
      .orderBy("created_at", "desc",)
      .executeTakeFirst();

    tipId = newest?.id ?? null;
  }

  if (tipId === null) { return undefined; }
  const pathIds = await walkMessagePath(database, chatId, tipId,);
  if (pathIds.length === 0) { return undefined; }

  const rows = await database
    .selectFrom("messages",)
    .select(["id", "content", "metadata",],)
    .where("id", "in", pathIds,)
    .execute();

  const byId = new Map(rows.map((row,) => [row.id, row,]),);
  const walk = pathIds
    .map((id,) => byId.get(id,))
    .filter((row,) => row !== undefined);

  return findValidCheckpoint(walk, branchId ?? undefined,)?.summary;
}

/**
 * Fetch the chat context and the chat's recent messages in one concurrent
 * batch. A rejected leg throws with per-leg labels: the old single blanket
 * message blamed the chat-context lookup even when the messages query was
 * the leg that failed.
 * @param database - Kysely instance
 * @param chatId - Target chat
 * @param actorId - Acting actor id
 * @returns the dispatch context (chronological message history)
 * @throws {Error} When either lookup rejects
 */
export async function fetchDispatchContext(
  database: Kysely<DB>,
  chatId: string,
  actorId: string,
): Promise<DispatchContext> {
  const settled = await Promise.allSettled([
    fetchChatAndRole(database, chatId, actorId,),
    database
      .selectFrom("messages",)
      .select(["id", "role", "content", "created_at", "metadata",],)
      .where("chat_id", "=", chatId,)
      .orderBy("created_at", "desc",)
      .limit(50,)
      .execute(),
  ],);

  const failures: string[] = [];
  for (const [index, outcome,] of settled.entries()) {
    if (outcome.status !== "rejected") { continue; }
    const leg = index === 0 ? "chat context lookup" : "recent messages lookup";
    failures.push(`${leg}: ${toErrorMessage(outcome.reason,)}`,);
  }

  if (failures.length > 0) {
    throw new Error(`dispatchCommand: ${failures.join("; ",)}`,);
  }

  const context = settled[0]?.status === "fulfilled"
    ? settled[0].value
    : { chat: undefined, role: ChatParticipantRole.Member, userRole: null, currentCharacter: undefined, };

  const recent = settled[1]?.status === "fulfilled" ? settled[1].value : [];
  const chronological = recent.slice().reverse();

  return {
    chat: context.chat,
    role: context.role,
    userRole: context.userRole,
    currentCharacter: context.currentCharacter,
    // Stored newest-first; the command context expects chronological order.
    messages: chronological,
    // Latest valid checkpoint on the ACTIVE BRANCH's full root-to-tip walk
    // (the sequence the stamper hashed), not the 50-row window — see
    // dispatchCheckpointSummary.
    summary: await dispatchCheckpointSummary(database, chatId, context.chat?.active_branch_id,),
  };
}
