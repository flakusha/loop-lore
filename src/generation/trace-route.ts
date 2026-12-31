// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Prompt/turn trace read route (why-this-output inspector).
 *
 * Reconstructs one seeded turn from already-persisted facts only:
 *   - messages (target, parent, sibling/child replies, tool results)
 *   - generation_attempts (per-call usage, status, cancel/failure, retry chain)
 *   - messages.metadata.quality.layerTrace (section/compression counts)
 *   - telemetry_events event_type='aux.call' correlated by chat + time window
 *
 * No new table, event, or parallel trace store is introduced. The response is
 * bounded and only exposed to a chat owner or an `admin.chat` holder; public
 * chat visibility and participant membership do not grant content access.
 */
import type { Kysely, } from "kysely";
import { isChatOwner, } from "../chat/service";
import type { DB, } from "../db/schema";
import {
  badRequestResponse,
  forbiddenResponse,
  jsonResponse,
  notFoundResponse,
  requireUserId,
} from "../routes/http-utils";
import { hashId, } from "../telemetry/service";
import { can, } from "../users/permissions";
import {
  buildTraceAttempt,
  buildTraceMessage,
  buildTraceUsage,
  collectToolCallIds,
  compareMessages,
  findSiblingLayerTrace,
  parseLayerTrace,
  parseToolCalls,
  parseToolResult,
} from "./trace-assemble";
import { collectTurnTimes, parseAuxEvent, toMs, } from "./trace-aux";
import {
  auxCorrelationWindow,
  collectTurnRows,
  fetchAuxRows,
  fetchToolResultCandidates,
  fetchTurnAttempts,
} from "./trace-collect";
import {
  type ChatTracePayload,
  MAX_TOOL_CALLS,
  MAX_TRACE_AUX,
  MAX_TRACE_MESSAGES,
  MAX_TRACE_TOOL_RESULTS,
  MESSAGE_COLUMNS,
  type TraceAuxCall,
  type TraceMessageRow,
} from "./trace-types";

export {
  AUX_WINDOW_PAD_MS,
  type AuxEventRow,
  type ChatTracePayload,
  MAX_ERROR_CHARS,
  MAX_TEXT_FIELD_CHARS,
  MAX_TOOL_CALLS,
  MAX_TRACE_ATTEMPTS,
  MAX_TRACE_AUX,
  MAX_TRACE_CONTENT_CHARS,
  MAX_TRACE_MESSAGES,
  MAX_TRACE_SECTIONS,
  MAX_TRACE_TOOL_RESULTS,
  MESSAGE_COLUMNS,
  type TraceAttempt,
  type TraceAttemptRow,
  type TraceAuxCall,
  type TraceMessage,
  type TraceMessageRow,
  type TraceToolCall,
  type TraceToolResult,
  type TraceUsage,
} from "./trace-types";

/**
 * Read one bounded trace payload for a chat message.
 * @param database - Kysely handle
 * @param chatId - owning chat id
 * @param messageId - target message id
 * @param userId - authenticated user id (null for anonymous)
 * @param userRole - authenticated role
 * @returns JSON response (401/403/404/400 on refusal)
 */
export async function handleChatTrace(
  database: Kysely<DB>,
  chatId: string,
  messageId: string,
  userId?: string | null,
  userRole?: string | null,
): Promise<Response> {
  if (!chatId || !messageId) {
    return badRequestResponse("chatId and messageId are required",);
  }

  const authUserId = requireUserId({ userId, },);
  if (typeof authUserId !== "string") { return authUserId; }

  const chat = await database
    .selectFrom("chats",)
    .select(["id",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  if (!chat) { return notFoundResponse("Chat not found",); }

  // Content access is owner-or-explicit-admin only. `checkChatAccess` also
  // admits participants and public-chat readers; those must not see prompt
  // traces just because the chat is readable.
  const owner = await isChatOwner(database, chatId, authUserId,);
  if (!owner && !can(userRole, "admin.chat",)) {
    return forbiddenResponse("Forbidden",);
  }

  const target = await database
    .selectFrom("messages",)
    .select(MESSAGE_COLUMNS,)
    .where("id", "=", messageId,)
    .where("chat_id", "=", chatId,)
    .executeTakeFirst();

  if (!target) { return notFoundResponse("Message not found",); }

  const turnParentId = target.role === "user" ? target.id : (target.parent_id ?? null);

  // ── Gather turn messages (target, parent, replies/tool results) ──────────
  const messageMap = new Map<string, TraceMessageRow>();
  for (const row of await collectTurnRows(database, chatId, target, turnParentId,)) {
    messageMap.set(row.id, row,);
  }

  // ── Matching generation attempts ────────────────────────────────────────
  const { rows: attemptsRows, truncated: attemptsTruncated, } = await fetchTurnAttempts(database, {
    chatId,
    target,
    turnParentId,
  },);

  // ── Time window for tool-result + aux correlation ───────────────────────
  const allRows = [...messageMap.values(),];
  const { min: turnStartMs, max: turnEndMs, } = collectTurnTimes(allRows, attemptsRows,);
  const { start: auxWindowStart, end: auxWindowEnd, } = auxCorrelationWindow(turnStartMs, turnEndMs,);
  const toolResultCandidates = await fetchToolResultCandidates(database, chatId, auxWindowStart, auxWindowEnd,);
  const knownToolCallIds = collectToolCallIds(allRows,);
  const toolResults = toolResultCandidates
    .filter((row,) => {
      if (row.id === target.id) { return true; }
      const meta = parseToolResult(row.metadata,);
      if (meta.toolCallId && knownToolCallIds.has(meta.toolCallId,)) { return true; }
      const ms = toMs(row.created_at,);
      return ms !== null && ms >= turnStartMs && ms <= turnEndMs;
    },)
    .slice(0, MAX_TRACE_TOOL_RESULTS,);

  for (const row of toolResults) { messageMap.set(row.id, row,); }
  for (const row of messageMap.values()) {
    for (const call of parseToolCalls(row.tool_calls,)) {
      if (call.id) { knownToolCallIds.add(call.id,); }
    }

    const meta = parseToolResult(row.metadata,);
    if (meta.toolCallId) { knownToolCallIds.add(meta.toolCallId,); }
  }

  // ── Bound + order messages ──────────────────────────────────────────────
  const sortedMessages = [...messageMap.values(),].sort(compareMessages,);
  let boundedMessages = sortedMessages;
  let messagesTruncated = false;
  if (sortedMessages.length > MAX_TRACE_MESSAGES) {
    messagesTruncated = true;
    const withoutTarget = sortedMessages.filter((row,) => row.id !== target.id);
    boundedMessages = [target, ...withoutTarget.slice(0, MAX_TRACE_MESSAGES - 1,),].sort(compareMessages,);
  }

  // ── Correlated aux telemetry rows ───────────────────────────────────────
  const chatIdHash = hashId(chatId,);
  const chatIdCandidates = chatIdHash && chatIdHash !== chatId ? [chatIdHash, chatId,] : [chatId,];
  const auxRows = await fetchAuxRows(database, chatIdCandidates, auxWindowStart, auxWindowEnd,);
  const auxTruncated = auxRows.length > MAX_TRACE_AUX;
  const auxTrail = auxRows.slice(0, MAX_TRACE_AUX,).map(parseAuxEvent,).filter((row,): row is TraceAuxCall =>
    row !== null
  );

  // ── Layer trace + quality summary ───────────────────────────────────────
  const layerTrace = parseLayerTrace(target.metadata,) ??
    findSiblingLayerTrace(boundedMessages, target.id,);

  const toolCallIds = [...knownToolCallIds,].slice(0, MAX_TOOL_CALLS * 4,);
  const traceId = `${chatId}:${target.id}`;
  const payload: ChatTracePayload = {
    traceId,
    chatId,
    targetMessageId: target.id,
    turnParentMessageId: turnParentId,
    messages: boundedMessages.map(buildTraceMessage,),
    messagesTruncated,
    attempts: attemptsRows.map(buildTraceAttempt,),
    attemptsTruncated,
    usage: buildTraceUsage(attemptsRows, target,),
    layerTrace,
    auxTrail,
    auxTruncated,
    correlation: {
      traceId,
      chatId,
      targetMessageId: target.id,
      turnParentMessageId: turnParentId,
      attemptIds: attemptsRows.map((row,) => row.id),
      toolCallIds,
      auxEventIds: auxTrail.map((row,) => row.id),
      auxScope: {
        chatIdHash,
        windowStart: auxWindowStart,
        windowEnd: auxWindowEnd,
      },
    },
  };

  return jsonResponse(payload,);
}
