// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 511
// Cohesive single-purpose poll service (types + logic together).

/**
 * Message polls (TASK-message-polls-votes).
 *
 * One poll per message; participants vote via `poll_votes`. Single-choice
 * polls replace the voter's previous option; multi-choice polls toggle an
 * option (the (poll_id, user_id, option_idx) unique constraint dedups
 * double-votes at the schema level). Closed polls reject votes with a
 * `conflict` ServiceError (HTTP 409 at the route layer).
 */
import { type Kysely, sql, type Transaction, } from "kysely";
import type { DB, } from "../../db/schema";
import { can, } from "../../users/permissions";
import { jsonParseOr, safeJsonStringify, uid, } from "../../utils";
import { parseExpiryMs, } from "../../utils/date";
import { checkChatAccess, } from "./access";
import { checkMergeAccess, } from "./merge/merge-service";
import { isChatOwner, } from "./owners-core";
import type { ServiceError, } from "./types";

// ── Types ──────────────────────────────────────────────────────────────────

/** */
export interface PollTally {
  optionIdx: number;
  count: number;
}

/** A poll with per-option tallies and the viewer's current votes. */
export interface MessagePoll {
  id: string;
  messageId: string;
  question: string;
  options: string[];
  multi: boolean;
  closed: boolean;
  closesAt: string | null;
  createdBy: string;
  tallies: PollTally[];
  viewerOptionIdxs: number[];
}

/** Parameters every single-poll operation shares. */
export interface PollParams {
  database: Kysely<DB>;
  messageId: string;
  userId: string;
  userRole: string | null;
}

/** Result every single-poll operation returns. */
export type PollResult =
  | { ok: true; poll: MessagePoll }
  | { ok: false; error: ServiceError };

/** */
export interface CreatePollParams extends PollParams {
  question: string;
  options: string[];
  multi: boolean;
  closesAt?: string | null;
}

/** */
export type CreatePollResult = PollResult;

/** */
export interface VotePollParams extends PollParams {
  optionIdx: number;
}

/** */
export type VotePollResult = PollResult;

/** */
export type ClosePollParams = PollParams;

/** */
export type ClosePollResult = PollResult;

/** */
export interface ListPollsParams {
  database: Kysely<DB>;
  chatId: string;
  userId: string;
  userRole: string | null;
}

/** */
export type ListPollsResult =
  | { ok: true; polls: MessagePoll[] }
  | { ok: false; error: ServiceError };

/** */
export type GetPollParams = PollParams;

/** */
export type GetPollResult = PollResult;

// ── Limits ─────────────────────────────────────────────────────────────────

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 10;
const MAX_QUESTION_LENGTH = 500;
const MAX_OPTION_LENGTH = 200;

// ── Helpers ────────────────────────────────────────────────────────────────

/**
 * Validate poll options (trimmed, non-empty, within limits).
 * @throws never — returns a ServiceError instead
 */
function validatePollInput(
  question: string,
  options: string[],
): ServiceError | null {
  if (question.trim().length === 0 || question.length > MAX_QUESTION_LENGTH) {
    return {
      code: "bad_request",
      message: `Poll question must be 1-${MAX_QUESTION_LENGTH} characters`,
    };
  }

  if (
    options.length < MIN_OPTIONS ||
    options.length > MAX_OPTIONS ||
    options.some((o,) => o.trim().length === 0 || o.length > MAX_OPTION_LENGTH)
  ) {
    return {
      code: "bad_request",
      message: `Poll needs ${MIN_OPTIONS}-${MAX_OPTIONS} non-empty options (max ${MAX_OPTION_LENGTH} chars each)`,
    };
  }

  return null;
}

/**
 * Resolve a message's chat and verify access. Reads use read-level
 * `checkChatAccess`; writes (`gate: "write"`) require participant-level
 * membership via `checkMergeAccess` (participant/creator/owner/admin.chat).
 */
async function resolveMessageAccess(
  database: Kysely<DB>,
  messageId: string,
  userId: string,
  userRole: string | null,
  gate: "read" | "write" = "read",
): Promise<{ ok: true; chatId: string } | { ok: false; error: ServiceError }> {
  const msg = await database
    .selectFrom("messages",)
    .select(["chat_id",],)
    .where("id", "=", messageId,)
    .executeTakeFirst();

  if (!msg) {
    return { ok: false, error: { code: "not_found", message: "Message not found", }, };
  }

  const access = gate === "write"
    ? await checkMergeAccess(database, msg.chat_id, userId, userRole,)
    : await checkChatAccess(database, msg.chat_id, userId, userRole,);

  if (!access.ok) {
    return { ok: false, error: { code: "not_found", message: "Message not found", }, };
  }

  return { ok: true, chatId: msg.chat_id, };
}

/** A poll is closed once explicitly closed or past its closes_at deadline. */
function isPollClosed(closedAt: string | null, closesAt: string | null,): boolean {
  if (closedAt !== null) { return true; }
  const deadline = parseExpiryMs(closesAt,);
  return deadline !== null && deadline <= Date.now();
}

/** Fetch a poll row with tallies and the viewer's votes. */
async function hydratePoll(
  database: Kysely<DB>,
  pollId: string,
  messageId: string,
  viewerId: string,
): Promise<MessagePoll | null> {
  const poll = await database
    .selectFrom("message_polls",)
    .select([
      "id",
      "question",
      "options",
      "multi",
      "closes_at",
      "closed_at",
      "created_by",
    ],)
    .where("id", "=", pollId,)
    .executeTakeFirst();

  if (!poll) { return null; }

  const votes = await database
    .selectFrom("poll_votes",)
    .select(["user_id", "option_idx",],)
    .where("poll_id", "=", pollId,)
    .execute();

  return buildMessagePoll(poll, messageId, votes, viewerId,);
}

/** Is this user allowed to close the poll (creator, chat owner, admin)? */
async function canClosePoll(
  database: Kysely<DB>,
  chatId: string,
  createdBy: string,
  userId: string,
  userRole: string | null,
): Promise<boolean> {
  if (createdBy === userId) { return true; }
  if (can(userRole, "admin.chat",)) { return true; }
  return isChatOwner(database, chatId, userId,);
}

// ── Service ────────────────────────────────────────────────────────────────

/** Poll row fields shared by every single-poll query and the chat list. */
interface PollRowFields {
  id: string;
  question: string;
  options: string;
  multi: number;
  closes_at: string | null;
  closed_at: string | null;
  created_by: string;
}

/** Parse a poll options JSON column into its string options. */
function parsePollOptions(optionsJson: string,): string[] {
  const parsed: unknown = jsonParseOr(optionsJson, null,);
  return Array.isArray(parsed,) ? parsed.filter((o,): o is string => typeof o === "string") : [];
}

/** Build a MessagePoll from a poll row + its votes (hydrate + list share this). */
function buildMessagePoll(
  row: PollRowFields,
  messageId: string,
  votes: { user_id: string; option_idx: number }[],
  viewerId: string,
): MessagePoll {
  const tallies = new Map<number, number>();
  const viewerOptionIdxs: number[] = [];
  for (const v of votes) {
    tallies.set(v.option_idx, (tallies.get(v.option_idx,) ?? 0) + 1,);
    if (v.user_id === viewerId) { viewerOptionIdxs.push(v.option_idx,); }
  }

  return {
    id: row.id,
    messageId,
    question: row.question,
    options: parsePollOptions(row.options,),
    multi: row.multi !== 0,
    closed: isPollClosed(row.closed_at, row.closes_at,),
    closesAt: row.closes_at,
    createdBy: row.created_by,
    tallies: Array.from(tallies, ([optionIdx, count,],) => ({ optionIdx, count, }),),
    viewerOptionIdxs,
  };
}

/** Fetch a poll row by its message id (all fields the single-poll ops need). */
async function loadPollByMessage(
  database: Kysely<DB>,
  messageId: string,
): Promise<PollRowFields | undefined> {
  return await database
    .selectFrom("message_polls",)
    .select(["id", "question", "options", "multi", "closes_at", "closed_at", "created_by",],)
    .where("message_id", "=", messageId,)
    .executeTakeFirst();
}

/** Hydrate a poll, or the shared poll-not-found result when it vanished. */
async function hydratePollResult(
  database: Kysely<DB>,
  pollId: string,
  messageId: string,
  userId: string,
): Promise<PollResult> {
  const poll = await hydratePoll(database, pollId, messageId, userId,);
  if (!poll) {
    return { ok: false, error: { code: "not_found", message: "Poll not found", }, };
  }

  return { ok: true, poll, };
}

/** Insert one vote row (unique constraint dedups double-votes); db or trx. */
async function insertPollVote(
  db: Kysely<DB> | Transaction<DB>,
  pollId: string,
  userId: string,
  optionIdx: number,
): Promise<void> {
  await db
    .insertInto("poll_votes",)
    .values({ id: uid(), poll_id: pollId, user_id: userId, option_idx: optionIdx, },)
    .onConflict((oc,) => oc.doNothing())
    .execute();
}

/**
 * Create the poll attached to a message (one per message).
 * @throws never — returns a Result instead
 */
export async function createPoll(
  params: CreatePollParams,
): Promise<CreatePollResult> {
  const { database, messageId, userId, userRole, question, options, multi, closesAt, } = params;
  const inputError = validatePollInput(question, options,);
  if (inputError) { return { ok: false, error: inputError, }; }

  const access = await resolveMessageAccess(database, messageId, userId, userRole, "write",);
  if (!access.ok) { return access; }

  const existing = await database
    .selectFrom("message_polls",)
    .select("id",)
    .where("message_id", "=", messageId,)
    .executeTakeFirst();

  if (existing) {
    return {
      ok: false,
      error: { code: "conflict", message: "Message already has a poll", },
    };
  }

  const pollId = uid();
  const serialized = safeJsonStringify(options.map((o,) => o.trim()),);
  if (!serialized.ok) {
    return {
      ok: false,
      error: { code: "bad_request", message: "Poll options could not be serialized", },
    };
  }

  try {
    await database
      .insertInto("message_polls",)
      .values({
        id: pollId,
        message_id: messageId,
        question: question.trim(),
        options: serialized.value,
        multi: multi ? 1 : 0,
        created_by: userId,
        closes_at: closesAt ?? null,
      },)
      .execute();
  } catch (error) {
    // A concurrent createPoll on the same message lost the race: the UNIQUE
    // index on message_polls.message_id rejects the second row. Translate it
    // into the same conflict Result the sequential pre-check returns, so the
    // route answers 409 instead of surfacing a raw driver error.
    if (!(error instanceof Error && error.message.includes("UNIQUE constraint failed",))) { throw error; }

    return {
      ok: false,
      error: { code: "conflict", message: "Message already has a poll", },
    };
  }

  const poll = await hydratePoll(database, pollId, messageId, userId,);
  if (!poll) {
    return {
      ok: false,
      error: { code: "bad_request", message: "Poll creation failed", },
    };
  }

  return { ok: true, poll, };
}

/**
 * Cast (or, for single-choice polls, replace) the viewer's vote.
 * Closed polls reject with `conflict`.
 * @throws never — returns a Result instead
 */
export async function votePoll(
  params: VotePollParams,
): Promise<VotePollResult> {
  const { database, messageId, userId, userRole, optionIdx, } = params;
  const access = await resolveMessageAccess(database, messageId, userId, userRole, "write",);
  if (!access.ok) { return access; }

  const poll = await loadPollByMessage(database, messageId,);

  if (!poll) {
    return { ok: false, error: { code: "not_found", message: "Poll not found", }, };
  }

  if (isPollClosed(poll.closed_at, poll.closes_at,)) {
    return {
      ok: false,
      error: { code: "conflict", message: "Poll is closed", },
    };
  }

  const parsed: unknown = jsonParseOr(poll.options, null,);
  const optionCount = Array.isArray(parsed,) ? parsed.length : 0;

  if (!Number.isInteger(optionIdx,) || optionIdx < 0 || optionIdx >= optionCount) {
    return {
      ok: false,
      error: { code: "bad_request", message: "Invalid option index", },
    };
  }

  // Re-check closed state inside the write transaction: the check above
  // is a stale read by the time a multi-choice insert (or the single-
  // choice replace) lands, so a poll closed in between would still take
  // the vote. Single choice also replaces the previous option atomically
  // so two concurrent votes cannot both land or drop a vote (the unique
  // constraint on (poll_id, user_id, option_idx) makes the insert the
  // sole authority).
  const closedNow = await database.transaction().execute(async (trx,) => {
    const fresh = await trx
      .selectFrom("message_polls",)
      .select(["closed_at", "closes_at",],)
      .where("id", "=", poll.id,)
      .executeTakeFirst();

    if (!fresh || isPollClosed(fresh.closed_at, fresh.closes_at,)) { return true; }

    if (poll.multi === 0) {
      await trx
        .deleteFrom("poll_votes",)
        .where("poll_id", "=", poll.id,)
        .where("user_id", "=", userId,)
        .execute();
    }

    await insertPollVote(trx, poll.id, userId, optionIdx,);
    return false;
  },);

  if (closedNow) {
    return {
      ok: false,
      error: { code: "conflict", message: "Poll is closed", },
    };
  }

  return await hydratePollResult(database, poll.id, messageId, userId,);
}

/**
 * Close a poll (creator, chat owner, or admin). Idempotent: closing an
 * already-closed poll returns the current state.
 * @throws never — returns a Result instead
 */
export async function closePoll(
  params: ClosePollParams,
): Promise<ClosePollResult> {
  const { database, messageId, userId, userRole, } = params;
  const access = await resolveMessageAccess(database, messageId, userId, userRole,);
  if (!access.ok) { return access; }

  const poll = await loadPollByMessage(database, messageId,);

  if (!poll) {
    return { ok: false, error: { code: "not_found", message: "Poll not found", }, };
  }

  if (poll.closed_at === null) {
    const allowed = await canClosePoll(
      database,
      access.chatId,
      poll.created_by,
      userId,
      userRole,
    );

    if (!allowed) {
      return {
        ok: false,
        error: { code: "forbidden", message: "Only the poll creator, chat owner, or admin can close a poll", },
      };
    }

    await database
      .updateTable("message_polls",)
      .set({ closed_at: new Date().toISOString(), },)
      .where("id", "=", poll.id,)
      .execute();
  }

  return await hydratePollResult(database, poll.id, messageId, userId,);
}

/**
 * Read the poll attached to a message with tallies and the viewer's votes.
 * @throws never — returns a Result instead
 */
export async function getMessagePoll(
  params: GetPollParams,
): Promise<GetPollResult> {
  const { database, messageId, userId, userRole, } = params;
  const access = await resolveMessageAccess(database, messageId, userId, userRole,);
  if (!access.ok) { return access; }

  const row = await loadPollByMessage(database, messageId,);
  if (!row) {
    return { ok: false, error: { code: "not_found", message: "Poll not found", }, };
  }

  return await hydratePollResult(database, row.id, messageId, userId,);
}

/** A vote row as it is needed to build the per-poll tallies. */
interface PollVoteRow {
  poll_id: string;
  user_id: string;
  option_idx: number;
}

/** Maximum polls returned for one chat by a single list call. */
const MAX_POLLS_PER_CHAT = 100;

/**
 * List every poll in a chat with tallies and the viewer's votes.
 *
 * Set-based: one query for the poll page and one for the votes of those
 * polls. The per-poll hydrate loop made the query count grow with the poll
 * count (2N+2); the returned rows are the same shape as before.
 * @throws never — returns a Result instead
 */
export async function listChatPolls(
  params: ListPollsParams,
): Promise<ListPollsResult> {
  const { database, chatId, userId, userRole, } = params;
  const access = await checkChatAccess(database, chatId, userId, userRole,);
  if (!access.ok) {
    return { ok: false, error: { code: "not_found", message: "Chat not found", }, };
  }

  const rows = await database
    .selectFrom("message_polls",)
    .innerJoin("messages", "messages.id", "message_polls.message_id",)
    .select([
      "message_polls.id",
      "message_polls.message_id",
      "message_polls.question",
      "message_polls.options",
      "message_polls.multi",
      "message_polls.closes_at",
      "message_polls.closed_at",
      "message_polls.created_by",
    ],)
    .where("messages.chat_id", "=", chatId,)
    .orderBy(sql`message_polls.rowid`, "asc",)
    .limit(MAX_POLLS_PER_CHAT,)
    .execute();

  const pollIds = rows.map((row,) => row.id);
  const votes: PollVoteRow[] = pollIds.length === 0 ? [] : await database
    .selectFrom("poll_votes",)
    .select(["poll_id", "user_id", "option_idx",],)
    .where("poll_id", "in", pollIds,)
    .execute();

  const votesByPoll = new Map<string, PollVoteRow[]>();
  for (const vote of votes) {
    const bucket = votesByPoll.get(vote.poll_id,);
    if (bucket) {
      bucket.push(vote,);
    } else {
      votesByPoll.set(vote.poll_id, [vote,],);
    }
  }

  const polls: MessagePoll[] = rows.map((row,) =>
    buildMessagePoll(row, row.message_id, votesByPoll.get(row.id,) ?? [], userId,)
  );

  return { ok: true, polls, };
}
