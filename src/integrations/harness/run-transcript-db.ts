// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bounded, structure-aware transcript peek for ONE own harness run. The
 * persisted rows are `messages` written by `persistHarnessTurn` and keyed to a
 * run by the ACP session id stamped in their metadata; scope is the caller's
 * actor/chat, so a foreign or unknown run id is indistinguishable from
 * not-found. Only structure is summarized - never content.
 */
import { type Kysely, sql, } from "kysely";
import type { DB, } from "../../db/schema";
import { safeJsonParse, } from "../../utils";
import { getOwnHarnessRun, } from "./run-history-db";
import { type HarnessRunJoinKeys, warn, } from "./run-log-db";

/** Max transcript rows a {@link getOwnRunTranscript} result carries. */
export const MAX_RUN_TRANSCRIPT_ROWS = 20;
/** Max tool-result child rows folded into a {@link getOwnRunTranscript} result. */
export const MAX_RUN_TRANSCRIPT_TOOL_RESULTS = 200;

/** One structure-aware transcript row summary (never the stored text). */
export interface HarnessOwnTranscriptRow {
  id: string;
  status: string;
  /** Plaintext chars stored on the row (0 when only ciphertext exists). */
  chars: number;
  /** Tool names the assistant row requested (never the arguments). */
  toolNames: string[];
  hasThinking: boolean;
  /** Aggregated child `tool_result` rows for this row. */
  toolResults: { count: number; chars: number; errors: number; names: string[] };
  createdAt: string;
}

/** Bounded transcript peek for one own run. */
export interface HarnessOwnTranscript {
  /** ACP session id the persisted rows are keyed by; null when the run has none. */
  acpSessionId: string | null;
  /** Newest assistant rows first. */
  rows: HarnessOwnTranscriptRow[];
  /** True when older assistant rows exist beyond {@link MAX_RUN_TRANSCRIPT_ROWS}. */
  truncated: boolean;
  /** True when tool-result children hit {@link MAX_RUN_TRANSCRIPT_TOOL_RESULTS}. */
  toolResultsTruncated: boolean;
}

/**
 * Peek at the persisted transcript of ONE harness run the caller owns.
 *
 * Chat-visible transcript rows are `messages` rows written by
 * `persistHarnessTurn`; they are keyed to a run by the ACP session id stamped
 * in their metadata. Scope is enforced in the SQL WHERE (`chat_id` +
 * `actor_id`) plus the run check, so a foreign or unknown id is
 * indistinguishable from not-found. Only structure is summarized: ids,
 * statuses, char counts, tool names and child counts, never content.
 * Never throws.
 * @param database - database
 * @param keys - owning actor/chat scope
 * @param runId - harness_runs row id
 * @returns the bounded peek, or null when no own run matches
 */
export async function getOwnRunTranscript(
  database: Kysely<DB>,
  keys: HarnessRunJoinKeys,
  runId: string,
): Promise<HarnessOwnTranscript | null> {
  try {
    const run = await getOwnHarnessRun(database, keys, runId,);
    if (run === null) { return null; }
    if (!run.acpSessionId) {
      return { acpSessionId: null, rows: [], truncated: false, toolResultsTruncated: false, };
    }

    const rows = await database
      .selectFrom("messages",)
      .select(["id", "status", "tool_calls", "created_at",],)
      .select(sql<number>`coalesce(length(content_plaintext), 0)`.as("chars",),)
      .select(sql<number>`case when thinking is null or thinking = '' then 0 else 1 end`.as("has_thinking",),)
      .where("chat_id", "=", keys.chatId,)
      .where("actor_id", "=", keys.actorId,)
      .where(sql<boolean>`json_valid(metadata) AND json_extract(metadata, '$.acp_session_id') = ${run.acpSessionId}`,)
      .orderBy("created_at", "desc",)
      .orderBy("id", "desc",)
      .limit(MAX_RUN_TRANSCRIPT_ROWS + 1,)
      .execute();

    const truncated = rows.length > MAX_RUN_TRANSCRIPT_ROWS;
    const kept = rows.slice(0, MAX_RUN_TRANSCRIPT_ROWS,);
    const ids = kept.map((row,) => row.id);

    const children = ids.length === 0 ? [] : await database
      .selectFrom("messages",)
      .select(["parent_id", "metadata",],)
      .select(sql<number>`coalesce(length(content_plaintext), 0)`.as("chars",),)
      .where("chat_id", "=", keys.chatId,)
      .where("actor_id", "=", keys.actorId,)
      .where("parent_id", "in", ids,)
      .limit(MAX_RUN_TRANSCRIPT_TOOL_RESULTS + 1,)
      .execute();

    const toolResultsTruncated = children.length > MAX_RUN_TRANSCRIPT_TOOL_RESULTS;
    const byParent = foldToolResults(children.slice(0, MAX_RUN_TRANSCRIPT_TOOL_RESULTS,),);

    return {
      acpSessionId: run.acpSessionId,
      truncated,
      toolResultsTruncated,
      rows: kept.map((row,) => summarizeTranscriptRow(row, byParent.get(row.id,),)),
    };
  } catch (error) {
    warn("harness run transcript read failed", error, runId,);
    return null;
  }
}

/** Per-parent aggregation of bounded tool-result child rows. */
type ToolResultStats = { count: number; chars: number; errors: number; names: Set<string> };

/**
 * Fold bounded tool-result child rows into per-parent stats. Only counts,
 * char totals and tool names survive; content is never read.
 * @param children - bounded child rows
 * @returns stats keyed by parent message id
 */
function foldToolResults(
  children: readonly { parent_id: string | null; metadata: string | null; chars: number }[],
): Map<string, ToolResultStats> {
  const byParent = new Map<string, ToolResultStats>();
  for (const child of children) {
    if (child.parent_id === null) { continue; }
    const entry = byParent.get(child.parent_id,) ?? { count: 0, chars: 0, errors: 0, names: new Set<string>(), };
    entry.count += 1;
    entry.chars += child.chars;
    const meta = safeJsonParse<{ tool_name?: unknown; tool_error?: unknown }>(child.metadata ?? "",);
    if (meta.ok && typeof meta.value === "object" && meta.value !== null) {
      if (typeof meta.value.tool_name === "string") { entry.names.add(meta.value.tool_name,); }
      if (meta.value.tool_error === true) { entry.errors += 1; }
    }

    byParent.set(child.parent_id, entry,);
  }

  return byParent;
}

/**
 * Tool names an assistant row requested. Arguments are parsed but discarded.
 * @param toolCalls - stored `tool_calls` JSON
 * @returns the names, in stored order
 */
function toolNamesOf(toolCalls: string | null,): string[] {
  const calls = safeJsonParse<{ function?: { name?: unknown } }[]>(toolCalls ?? "",);
  if (!calls.ok || !Array.isArray(calls.value,)) { return []; }
  return calls.value.map((call,) => call?.function?.name).filter((name,): name is string => typeof name === "string");
}

/**
 * Structure-only summary of one assistant transcript row.
 * @param row - bounded row columns
 * @param stats - child tool-result stats, when any
 * @returns the summary (no content)
 */
function summarizeTranscriptRow(
  row: {
    id: string;
    status: string;
    chars: number;
    tool_calls: string | null;
    has_thinking: number;
    created_at: string;
  },
  stats: ToolResultStats | undefined,
): HarnessOwnTranscriptRow {
  return {
    id: row.id,
    status: row.status,
    chars: row.chars,
    toolNames: toolNamesOf(row.tool_calls,),
    hasThinking: row.has_thinking === 1,
    toolResults: {
      count: stats?.count ?? 0,
      chars: stats?.chars ?? 0,
      errors: stats?.errors ?? 0,
      names: stats ? [...stats.names,] : [],
    },
    createdAt: row.created_at,
  };
}
