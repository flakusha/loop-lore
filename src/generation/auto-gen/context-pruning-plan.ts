// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { type Kysely, sql, } from "kysely";
import { getContextWindowForModel, } from "../../admin/model-capabilities";
import type { CountableMessage, } from "../../chat";
import type { DB, } from "../../db/schema";

/** Safe fallback when no registered context window resolves for this chat. */
const FALLBACK_CONTEXT_TOKENS = 32_000;

/** Row shape fetched for pruning and promotion. */
export type ContextMessageRow = {
  id: string;
  role: string;
  content: string;
  created_at: string;
  token_count_total: number | null;
  actor_id: string;
  provider: string | null;
  model_id: string | null;
};

/**
 * Resolve the effective context window: min(desired, model max) when both are
 * known, the registered model window when no desired cap is configured, and
 * the 32K fallback when neither is known.
 * @param modelContextTokens - registered model window, or null when unknown
 * @param recommendedContextTokens - server-config desired window (0/unset = auto)
 * @returns effective token window, always positive
 */
export function resolveDesiredContextTokens(
  modelContextTokens: number | null,
  recommendedContextTokens?: number,
): number {
  const configured = typeof recommendedContextTokens === "number" &&
      Number.isFinite(recommendedContextTokens,) && recommendedContextTokens > 0
    ? Math.floor(recommendedContextTokens,)
    : null;

  const model = typeof modelContextTokens === "number" &&
      Number.isFinite(modelContextTokens,) && modelContextTokens > 0
    ? Math.floor(modelContextTokens,)
    : null;

  if (configured === null) { return model ?? FALLBACK_CONTEXT_TOKENS; }
  if (model === null) { return configured; }

  return Math.min(configured, model,);
}

/**
 * Match count-only prune output back to fetched rows by role:content,
 * consuming each row at most once so duplicate texts stay distinct.
 * @param candidates
 * @param rows
 * @returns matching rows in candidate order
 */
export function matchRows<T extends ContextMessageRow,>(
  candidates: readonly CountableMessage[],
  rows: readonly T[],
): T[] {
  const buckets = new Map<string, T[]>();
  for (const row of rows) {
    const key = `${row.role}:${row.content}`;
    const bucket = buckets.get(key,) ?? [];
    bucket.push(row,);
    buckets.set(key, bucket,);
  }

  const matched: T[] = [];
  for (const candidate of candidates) {
    const bucket = buckets.get(`${candidate.role}:${candidate.content}`,);
    const row = bucket?.shift();
    if (row) { matched.push(row,); }
  }

  return matched;
}

/**
 * Registered window for one provider/model pin, or null when unknown.
 * @param db
 * @param provider
 * @param modelId
 * @returns registered window, or null when unknown
 */
export async function contextTokensForPin(
  db: Kysely<DB>,
  provider: string | null,
  modelId: string | null,
): Promise<number | null> {
  if (!provider || !modelId) { return null; }

  const resolved = await getContextWindowForModel(db, provider, modelId,);
  return resolved !== null && resolved > 0 ? resolved : null;
}

/**
 * Resolve the registered model context window for the newest pinned message.
 * Returns null when no positive registered window exists, so the desired-window
 * resolver can apply the 32K fallback explicitly.
 * @param db
 * @param messages
 * @returns registered window, or null when unknown
 */
export async function resolveContextTokens(
  db: Kysely<DB>,
  messages: readonly ContextMessageRow[],
): Promise<number | null> {
  const pinned = [...messages,].reverse().find(
    (m,) => m.provider !== null && m.model_id !== null,
  );

  return contextTokensForPin(db, pinned?.provider ?? null, pinned?.model_id ?? null,);
}

/** Bounds on the JS-side token total, computed without loading contents. */
export interface ContextProbe {
  count: number;
  tokensLo: number;
  tokensHi: number;
  provider: string | null;
  modelId: string | null;
  ambiguousPinned: boolean;
}

/**
 * Aggregate threshold inputs in SQL so the common per-turn check never
 * loads whole chat history. Fallback mirrors the JS token fallback
 * (null/0 -> ceil(len/4)); tokensLo uses the code-point length, tokensHi
 * its 2x ceiling (UTF-16 units are at most 2x code points), bounding
 * the exact JS total on both sides.
 * @param db
 * @param chatId
 * @returns probe bounds + newest-pin identity
 */
export async function probeContext(
  db: Kysely<DB>,
  chatId: string,
): Promise<ContextProbe> {
  const agg = await sql<{ n: number; lo: number; hi: number }>`
    SELECT COUNT(*) AS n,
      COALESCE(SUM(CASE WHEN token_count_total IS NOT NULL AND token_count_total != 0
        THEN token_count_total ELSE (length(content) + 3) / 4 END), 0) AS lo,
      COALESCE(SUM(CASE WHEN token_count_total IS NOT NULL AND token_count_total != 0
        THEN token_count_total ELSE (length(content) + 1) / 2 END), 0) AS hi
    FROM messages WHERE chat_id = ${chatId}
  `.execute(db,);

  const aggRow = agg.rows[0];

  const pinnedRows = await sql<{ provider: string; model_id: string }>`
    SELECT provider, model_id FROM messages
     WHERE chat_id = ${chatId} AND provider IS NOT NULL AND model_id IS NOT NULL
       AND created_at = (
         SELECT MAX(created_at) FROM messages
          WHERE chat_id = ${chatId} AND provider IS NOT NULL AND model_id IS NOT NULL
       )
     ORDER BY id DESC
  `.execute(db,);

  const firstPin = pinnedRows.rows[0];
  const pinKeys = new Set(pinnedRows.rows.map((r,) => r.provider + "|" + r.model_id),);

  return {
    ambiguousPinned: pinKeys.size > 1,
    count: Number(aggRow?.n ?? 0,),
    modelId: firstPin?.model_id ?? null,
    provider: firstPin?.provider ?? null,
    tokensHi: Number(aggRow?.hi ?? 0,),
    tokensLo: Number(aggRow?.lo ?? 0,),
  };
}
