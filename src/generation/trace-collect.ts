// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bounded DB reads used to reconstruct one turn's trace.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { toDate, } from "../utils/date";
import { toMs, } from "./trace-aux";
import {
  AUX_WINDOW_PAD_MS,
  type AuxEventRow,
  MAX_TRACE_ATTEMPTS,
  MAX_TRACE_AUX,
  MAX_TRACE_MESSAGES,
  MAX_TRACE_TOOL_RESULTS,
  MESSAGE_COLUMNS,
  type TraceAttemptRow,
  type TraceMessageRow,
} from "./trace-types";

/** Collect the target message, its parent, and child replies/tool results. */
export async function collectTurnRows(
  database: Kysely<DB>,
  chatId: string,
  target: TraceMessageRow,
  turnParentId: string | null,
): Promise<TraceMessageRow[]> {
  const messageMap = new Map<string, TraceMessageRow>();
  messageMap.set(target.id, target,);

  if (target.role !== "user" && target.parent_id) {
    const parent = await database
      .selectFrom("messages",)
      .select(MESSAGE_COLUMNS,)
      .where("chat_id", "=", chatId,)
      .where("id", "=", target.parent_id,)
      .executeTakeFirst();

    if (parent) { messageMap.set(parent.id, parent,); }
  }

  const parentIds = Array.from(new Set([target.id, turnParentId,].filter((v,): v is string => !!v),),);
  const children = await database
    .selectFrom("messages",)
    .select(MESSAGE_COLUMNS,)
    .where("chat_id", "=", chatId,)
    .where("parent_id", "in", parentIds,)
    .orderBy("created_at", "asc",)
    .orderBy("id", "asc",)
    .limit(MAX_TRACE_MESSAGES + 1,)
    .execute();

  for (const child of children) { messageMap.set(child.id, child,); }
  return [...messageMap.values(),];
}

export async function fetchTurnAttempts(
  database: Kysely<DB>,
  opts: { chatId: string; target: TraceMessageRow; turnParentId: string | null },
): Promise<{ rows: TraceAttemptRow[]; truncated: boolean }> {
  const { chatId, target, turnParentId, } = opts;
  const actorFilter = target.role === "user" ? null : target.actor_id || null;
  let query = database
    .selectFrom("generation_attempts",)
    .selectAll()
    .where("chat_id", "=", chatId,);

  if (turnParentId) {
    query = query.where("parent_message_id", "=", turnParentId,);
    if (actorFilter) { query = query.where("actor_id", "=", actorFilter,); }
  } else {
    // Initial greeting / parentless tool target: bound by message time.
    const center = toMs(target.created_at,) ?? Date.now();
    const from = toDate(center - 10 * 60_000,).toISOString();
    const to = toDate(center + 10 * 60_000,).toISOString();
    query = query
      .where("started_at", ">=", from,)
      .where("started_at", "<=", to,);

    if (actorFilter) { query = query.where("actor_id", "=", actorFilter,); }
  }

  const rowsDesc = await query
    .orderBy("started_at", "desc",)
    .orderBy("id", "desc",)
    .limit(MAX_TRACE_ATTEMPTS + 1,)
    .execute();

  const truncated = rowsDesc.length > MAX_TRACE_ATTEMPTS;
  return {
    rows: rowsDesc.slice(0, MAX_TRACE_ATTEMPTS,).reverse(),
    truncated,
  };
}

/** Compute the padded auxiliary correlation window around a turn. */
export function auxCorrelationWindow(
  minMs: number,
  maxMs: number,
): { start: string; end: string } {
  return {
    start: toDate(minMs - AUX_WINDOW_PAD_MS,).toISOString(),
    end: toDate(maxMs + AUX_WINDOW_PAD_MS,).toISOString(),
  };
}

export async function fetchToolResultCandidates(
  database: Kysely<DB>,
  chatId: string,
  windowStart: string,
  windowEnd: string,
): Promise<TraceMessageRow[]> {
  return database
    .selectFrom("messages",)
    .select(MESSAGE_COLUMNS,)
    .where("chat_id", "=", chatId,)
    .where("content_type", "=", "tool_result",)
    .where("created_at", ">=", windowStart,)
    .where("created_at", "<=", windowEnd,)
    .orderBy("created_at", "asc",)
    .orderBy("id", "asc",)
    .limit(MAX_TRACE_TOOL_RESULTS * 4,)
    .execute();
}

export async function fetchAuxRows(
  database: Kysely<DB>,
  chatIdCandidates: string[],
  windowStart: string,
  windowEnd: string,
): Promise<AuxEventRow[]> {
  return database
    .selectFrom("telemetry_events",)
    .select(["id", "event_data", "created_at",],)
    .where("event_type", "=", "aux.call",)
    .where("chat_id", "in", chatIdCandidates,)
    .where("created_at", ">=", windowStart,)
    .where("created_at", "<=", windowEnd,)
    .orderBy("created_at", "asc",)
    .orderBy("id", "asc",)
    .limit(MAX_TRACE_AUX + 1,)
    .execute();
}
