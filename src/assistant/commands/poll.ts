// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /poll — message polls in chat (TASK-poll-command-for-group-chat).
 *
 * Subcommands:
 *   /poll <question> <option…> [--multi] [--closes <iso>]  create
 *   /poll vote <messageId> <optionIndex>                    cast/replace a vote
 *   /poll close <messageId>                                close + post results
 *
 * Question and options can also be separated with `|`:
 *   /poll Best class? | Warrior | Mage | Rogue
 *
 * The poll service (src/chat/service/polls.ts) owns validation, access
 * checks, tallying and close permissions. This command only posts the
 * message the poll attaches to and formats the reply.
 */
import {
  closePoll,
  createPoll,
  type MessagePoll,
  votePoll,
} from "../../chat/service";
import {
  assertChatKeyAvailable,
  encryptMessageContent,
  getSmk,
  isEncryptionEnabled,
} from "../../crypto";
import {
  ContentEncoding,
  MessageContentFormat,
  MessageContentType,
  MessageRole,
  MessageStatus,
  MessageVisibility,
} from "../../db/enums";
import { indexMessageSearchTokens, } from "../../search";
import { toErrorMessage, uid, } from "../../utils";
import { parseIntOr, } from "../../utils/parse-number";
import { msg, sys, } from "./i18n/system-message";
import {
  type CommandContext,
  type CommandResult,
  registerCommand,
  type SystemMessageDescriptor,
  type SystemMessageParam,
} from "./registry";

/** A parsed creation request. */
interface PollDraft {
  question: string;
  options: string[];
  multi: boolean;
  closesAt: string | null;
}

/**
 * Parse `/poll` creation arguments. Supports `--multi`, `--closes <iso>` and
 * either quoted/positional tokens or `|`-separated question + options.
 * @param args - Raw command arguments
 * @returns The draft; empty options means the invocation was incomplete
 */
function parseDraft(args: string[],): PollDraft {
  const rest: string[] = [];
  let multi = false;
  let closesAt: string | null = null;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--multi") {
      multi = true;
    } else if (arg === "--closes") {
      closesAt = args[++i] ?? null;
    } else {
      rest.push(arg,);
    }
  }

  const piped = rest.join(" ",).split("|",).map((part,) => part.trim()).filter((part,) => part.length > 0);
  if (piped.length >= 3) {
    return { question: piped[0]!, options: piped.slice(1,), multi, closesAt, };
  }

  return {
    question: rest[0]?.trim() ?? "",
    options: rest.slice(1,),
    multi,
    closesAt,
  };
}

/**
 * Render a poll with per-option tallies and the viewer's own votes.
 * @param poll - Poll snapshot from the service
 * @returns The summary's catalog descriptor
 */
function formatPoll(poll: MessagePoll,): SystemMessageDescriptor {
  const lines: SystemMessageParam[] = poll.options.map((option, idx,) => {
    const count = poll.tallies.find((tally,) => tally.optionIdx === idx)?.count ?? 0;
    const mine = poll.viewerOptionIdxs.includes(idx,) ? " ✓" : "";
    return msg("assistant.poll.optionLine", { index: idx + 1, option, count, mine, },);
  },);

  if (poll.closed) { lines.push("", msg("assistant.poll.closedNote",),); }
  return msg("assistant.poll.summary", { question: poll.question, lines, },);
}

/**
 * Post the chat message a new poll attaches to, honoring message encryption.
 * @param ctx - Command context carrying the database, chat, actor and config
 * @param text - Poll question used as the message content
 * @returns The new message id
 * @throws {Error} When encryption is enabled but the context is incomplete
 */
async function insertPollMessage(ctx: CommandContext, text: string,): Promise<string> {
  const database = ctx.db!;
  const actorId = ctx.userId!;
  const messageId = uid();
  let content = text;
  let keyId: string | null = null;

  await assertChatKeyAvailable(database, ctx.chatId,);
  if (isEncryptionEnabled()) {
    if (!ctx.config) { throw new Error("encryption is enabled but the command context has no config",); }
    const smk = getSmk()!;
    const enc = await encryptMessageContent({
      database,
      chatId: ctx.chatId,
      actorId,
      plaintext: text,
      smk,
      pipeline: {
        threshold: ctx.config.encryption.compressThreshold,
        algorithm: ctx.config.encryption.compressAlgorithm,
      },
    },);

    content = enc.storedContent;
    keyId = enc.keyId;
  }

  await database
    .insertInto("messages",)
    .values({
      id: messageId,
      chat_id: ctx.chatId,
      actor_id: actorId,
      role: MessageRole.System,
      content,
      key_id: keyId,
      content_plaintext: text,
      content_format: MessageContentFormat.Markdown,
      content_type: MessageContentType.Text,
      content_encoding: ContentEncoding.Identity,
      status: MessageStatus.Confirmed,
      visibility: MessageVisibility.Visible,
    },)
    .execute();

  await indexMessageSearchTokens(database, {
    messageId,
    chatId: ctx.chatId,
    plaintext: text,
    keyId,
    plaintextMirror: text,
  },);

  return messageId;
}

registerCommand("poll", async (args, ctx,): Promise<CommandResult> => {
  const database = ctx.db;
  const userId = ctx.userId;
  if (!database) {
    return sys("assistant.poll.noDatabase",);
  }

  if (!userId) {
    return sys("assistant.poll.noUser",);
  }

  const serviceParams = { database, userId, userRole: ctx.userRole ?? null, };
  const sub = args[0]?.toLowerCase();

  if (sub === "vote") {
    const messageId = args[1];
    const optionIdx = parseIntOr(args[2] ?? "", NaN,);
    if (!messageId || Number.isNaN(optionIdx,)) {
      return sys("assistant.poll.usage",);
    }

    const result = await votePoll({ ...serviceParams, messageId, optionIdx, },);
    return result.ok
      ? sys("assistant.poll.voteRecorded", { poll: formatPoll(result.poll,), },)
      : sys("assistant.poll.voteFailed", { error: result.error.message, },);
  }

  if (sub === "close") {
    const messageId = args[1];
    if (!messageId) { return sys("assistant.poll.usage",); }

    const result = await closePoll({ ...serviceParams, messageId, },);
    return result.ok
      ? sys("assistant.poll.closed", { poll: formatPoll(result.poll,), },)
      : sys("assistant.poll.closeFailed", { error: result.error.message, },);
  }

  const draft = parseDraft(args,);
  if (draft.question.length === 0 || draft.options.length === 0) {
    return sys("assistant.poll.usage",);
  }

  let messageId: string;
  try {
    messageId = await insertPollMessage(ctx, draft.question,);
  } catch (error) {
    return sys("assistant.poll.postMessageFailed", { error: toErrorMessage(error,), },);
  }

  const result = await createPoll({
    ...serviceParams,
    messageId,
    question: draft.question,
    options: draft.options,
    multi: draft.multi,
    closesAt: draft.closesAt,
  },);

  if (!result.ok) {
    // Roll back the message we just posted: a poll-less message would be noise.
    await database.deleteFrom("messages",).where("id", "=", messageId,).execute().catch(() => undefined);
    return sys("assistant.poll.createFailed", { error: result.error.message, },);
  }

  // The poll message itself is the reply; the frontend re-lists messages.
  return { handled: true, };
}, { capabilities: ["write-chat",], },);
