// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { type RawBuilder, sql, } from "kysely";
import type { RerankHit, } from "../../memory/rerank";
import type { EmbedFn, RagScope, } from "../ingest/types";

/** Default result cap for a retrieval call. */
export const DEFAULT_RAG_TOP_K = 8;
/** Default fused-score floor. */
export const DEFAULT_RAG_MIN_SCORE = 0.25;
/** Default token budget for packed chunks. */
export const DEFAULT_RAG_MAX_TOKENS = 512;
/** Default lexical weight in weighted fusion. */
export const DEFAULT_RAG_LEXICAL_WEIGHT = 0.3;
/** Default vector weight in weighted fusion. */
export const DEFAULT_RAG_VECTOR_WEIGHT = 0.7;
/** Default visibility required when the caller does not ask for another tier. */
export const RAG_DEFAULT_VISIBILITY = "private";

/** Fusion strategy for lexical + vector candidates. */
export type RagFusionMode = "weighted" | "rrf";

/** Scope filter for a retrieval query. */
export interface RetrieveScope extends RagScope {
  visibility?: string;
}

/** Scope after normalization; at least one tenant/ownership dimension is set. */
export interface NormalizedRetrieveScope {
  userId?: string;
  worldId?: string;
  chatId?: string;
  visibility: string;
}

/** Injectable rerank hook; defaults to the shared llama.cpp rerank transport. */
export type RagRerankFn = (
  query: string,
  documents: string[],
  options: { topN: number; model?: string },
) => Promise<RerankHit[]>;

/** Options accepted by `retrieveRagContext`. */
export interface RetrieveOpts {
  topK?: number;
  /**
   * Maximum chunks kept per source (`sourceKind` + `sourceId`). Defaults to
   * `topK`, so a single source may fill every slot unless the caller caps it.
   */
  maxPerSource?: number;
  minScore?: number;
  scope?: RetrieveScope;
  model?: string;
  rerank?: boolean;
  maxTokens?: number;
  fusion?: RagFusionMode;
  lexicalWeight?: number;
  vectorWeight?: number;
  embed?: EmbedFn;
  rerankFn?: RagRerankFn;
  /** Per-call deadline in ms; expired retrievals reject (callers degrade). */
  timeoutMs?: number;
}

/** Citation-ready retrieved chunk returned by `retrieveRagContext`. */
export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  sourceKind: string;
  sourceId: string;
  title?: string;
  sourceUri?: string;
  content: string;
  score: number;
  cosineScore?: number;
  lexicalScore?: number;
  chunkIndex: number;
}

/** Lexical candidate from the FTS index. */
export interface FtsCandidate {
  chunkId: string;
  score: number;
}

/** Vector candidate from the cosine scan. */
export interface VectorCandidate {
  chunkId: string;
  score: number;
}

/** Candidate after lexical/vector fusion. */
export interface RankedCandidate {
  chunkId: string;
  score: number;
  cosineScore?: number;
  lexicalScore?: number;
}

/** Deterministic code-point ordering for chunk-id tie breaks. */
export function compareChunkId(a: string, b: string,): number {
  if (a < b) { return -1; }
  if (a > b) { return 1; }
  return 0;
}

function trimmedValue(value: string | undefined,): string | undefined {
  if (typeof value !== "string") { return undefined; }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * Normalize a retrieve scope and apply default-deny when no ownership or
 * tenant dimension is provided. Visibility defaults to `private`.
 * @param scope
 * @returns normalized scope or null when the scope is missing/empty
 */
export function normalizeRetrieveScope(scope: RetrieveScope | undefined,): NormalizedRetrieveScope | null {
  if (scope === null || scope === undefined) { return null; }
  const userId = trimmedValue(scope.userId,);
  const worldId = trimmedValue(scope.worldId,);
  const chatId = trimmedValue(scope.chatId,);
  if (userId === undefined && worldId === undefined && chatId === undefined) { return null; }
  const visibility = trimmedValue(scope.visibility,) ?? RAG_DEFAULT_VISIBILITY;
  return { userId, worldId, chatId, visibility, };
}

/**
 * Build the SQL predicate that filters documents to the normalized scope.
 * RD-3a NULL-tolerant AND: a provided dimension matches on equality OR NULL
 * (world docs carry NULL user/chat and must surface in prompts). R2-1: chat
 * scope is the sharing boundary when provided — a doc stamped with the
 * exact chat id matches regardless of its uploader (participant-shared),
 * while user/world docs still require the user dimension. R2-2: `public` docs match
 * instance-wide, still ANDed with the world dimension when provided.
 * Non-default visibility tiers keep exact-tier matching (NULL-tolerant dims).
 * @param scope
 * @param table - `rag_documents` reference (alias or table name; default `d`)
 * @returns SQL fragment for the WHERE clause
 */
export function buildRetrieveScopeClause(
  scope: NormalizedRetrieveScope,
  table = "d",
): RawBuilder<unknown> {
  const column = (name: string,) => sql.ref(`${table}.${name}`,);
  const dimension = (name: string, value: string | undefined,): RawBuilder<unknown> | undefined =>
    value === undefined ? undefined : sql`(${column(name,)} = ${value} OR ${column(name,)} IS NULL)`;

  const userDimension = dimension("scope_user_id", scope.userId,);
  // R2-1: exact-chat docs are participant-shared, so the uploader stamp
  // must not gate them when the caller supplies a chat scope.
  const relaxedUserDimension = userDimension !== undefined && scope.chatId !== undefined
    ? sql`(${userDimension} OR ${column("scope_chat_id",)} = ${scope.chatId})`
    : userDimension;

  const dimensions = [
    relaxedUserDimension,
    dimension("scope_world_id", scope.worldId,),
    dimension("scope_chat_id", scope.chatId,),
  ].filter((clause,): clause is RawBuilder<unknown> => clause !== undefined);

  if (scope.visibility !== RAG_DEFAULT_VISIBILITY) {
    return sql.join([sql`${column("visibility",)} = ${scope.visibility}`, ...dimensions,], sql` AND `,);
  }

  const privateBranch = sql.join(
    [sql`${column("visibility",)} = ${scope.visibility}`, ...dimensions,],
    sql` AND `,
  );

  const publicClauses: RawBuilder<unknown>[] = [sql`${column("visibility",)} = ${"public"}`,];
  const worldDimension = dimension("scope_world_id", scope.worldId,);
  if (worldDimension !== undefined) { publicClauses.push(worldDimension,); }
  const publicBranch = sql.join(publicClauses, sql` AND `,);

  return sql`(${privateBranch} OR ${publicBranch})`;
}
