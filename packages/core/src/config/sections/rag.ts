// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/rag.ts - RAG retrieval/ingest configuration
// (F4: rag config section. Defaults preserve the pre-F4 hardcoded behaviour:
//  topK 8 matches the route default, chunk knobs match
//  src/rag/ingest/chunk.ts, weights match src/rag/retrieve/types.ts,
//  minScore/maxTokens match DEFAULT_RAG_MIN_SCORE/DEFAULT_RAG_MAX_TOKENS,
//  upload cap matches the route 1 MiB document limit, and the per-minute
//  buckets + chunk budget + retrieve deadline are the RQ-5/Y-6 operator
//  numbers with the unified-search 2000 ms time-cap ceiling.)

export const RAG_DEFAULTS = {
  enabled: true,
  topK: 8,
  minScore: 0.25,
  maxTokens: 512,
  rerank: false,
  maxChunkChars: 1200,
  overlapChars: 200,
  lexicalWeight: 0.3,
  vectorWeight: 0.7,
  uploadMaxBytes: 1024 * 1024,
  maxChunksPerDoc: 2000,
  uploadPerMin: 10,
  queryPerMin: 60,
  retrieveTimeoutMs: 2000,
};

/**
 * RAG configuration section.
 */
export class RagSection {
  enabled = RAG_DEFAULTS.enabled;
  topK = RAG_DEFAULTS.topK;
  minScore = RAG_DEFAULTS.minScore;
  maxTokens = RAG_DEFAULTS.maxTokens;
  rerank = RAG_DEFAULTS.rerank;
  maxChunkChars = RAG_DEFAULTS.maxChunkChars;
  overlapChars = RAG_DEFAULTS.overlapChars;
  lexicalWeight = RAG_DEFAULTS.lexicalWeight;
  vectorWeight = RAG_DEFAULTS.vectorWeight;
  uploadMaxBytes = RAG_DEFAULTS.uploadMaxBytes;
  maxChunksPerDoc = RAG_DEFAULTS.maxChunksPerDoc;
  uploadPerMin = RAG_DEFAULTS.uploadPerMin;
  queryPerMin = RAG_DEFAULTS.queryPerMin;
  retrieveTimeoutMs = RAG_DEFAULTS.retrieveTimeoutMs;

  /**
   * @param overrides - partial section overrides
   */
  constructor(overrides?: Partial<RagSection>,) {
    Object.assign(this, overrides,);
  }
}

export type RagConfig = InstanceType<typeof RagSection>;

/** Fully resolved RAG knobs (every field concrete). */
export type ResolvedRagConfig = { [K in keyof typeof RAG_DEFAULTS]: (typeof RAG_DEFAULTS)[K] };

/**
 * Merge a (possibly partial) rag section over the defaults. Production
 * configs always carry a full section (load merges defaults); the fallback
 * keeps hand-built/legacy fixtures working without per-callsite guards.
 * @param rag - the config rag section, when present
 * @returns every RAG knob with defaults filled in
 */
export function resolveRagConfig(
  rag: Partial<RagConfig> | undefined,
): ResolvedRagConfig {
  return { ...RAG_DEFAULTS, ...rag, };
}

export const ragMeta = {
  type: "object",
  const: RagSection,
  description: "RAG retrieval and ingest configuration",
  properties: {
    enabled: {
      type: "boolean",
      default: RAG_DEFAULTS.enabled,
      description:
        "Master switch for RAG retrieval (prompt injection and search); uploads still store documents when disabled",
    },
    topK: {
      type: "integer",
      minimum: 1,
      default: RAG_DEFAULTS.topK,
      description: "Default number of chunks returned per retrieval",
    },
    minScore: {
      type: "number",
      minimum: 0,
      maximum: 1,
      default: RAG_DEFAULTS.minScore,
      description: "Minimum fused relevance score for a chunk to be returned (0-1)",
    },
    maxTokens: {
      type: "integer",
      minimum: 1,
      default: RAG_DEFAULTS.maxTokens,
      description: "Token budget for the packed retrieved chunks",
    },
    rerank: {
      type: "boolean",
      default: RAG_DEFAULTS.rerank,
      description: "Re-rank fused candidates with the configured rerank model when one is available",
    },
    maxChunkChars: {
      type: "integer",
      minimum: 1,
      default: RAG_DEFAULTS.maxChunkChars,
      description: "Maximum characters per ingested chunk",
    },
    overlapChars: {
      type: "integer",
      minimum: 0,
      default: RAG_DEFAULTS.overlapChars,
      description: "Characters repeated from the previous chunk at each boundary",
    },
    lexicalWeight: {
      type: "number",
      minimum: 0,
      default: RAG_DEFAULTS.lexicalWeight,
      description: "Weight of lexical (FTS) scores in hybrid fusion",
    },
    vectorWeight: {
      type: "number",
      minimum: 0,
      default: RAG_DEFAULTS.vectorWeight,
      description: "Weight of vector (cosine) scores in hybrid fusion",
    },
    uploadMaxBytes: {
      type: "integer",
      minimum: 1,
      default: RAG_DEFAULTS.uploadMaxBytes,
      description: "Maximum uploaded document size in bytes",
    },
    maxChunksPerDoc: {
      type: "integer",
      minimum: 1,
      default: RAG_DEFAULTS.maxChunksPerDoc,
      description: "Maximum chunks produced from a single uploaded document",
    },
    uploadPerMin: {
      type: "integer",
      minimum: 1,
      default: RAG_DEFAULTS.uploadPerMin,
      description: "Maximum document uploads per user per minute",
    },
    queryPerMin: {
      type: "integer",
      minimum: 1,
      default: RAG_DEFAULTS.queryPerMin,
      description: "Maximum retrieval queries per user per minute",
    },
    retrieveTimeoutMs: {
      type: "integer",
      minimum: 1,
      default: RAG_DEFAULTS.retrieveTimeoutMs,
      description: "Per-call retrieval deadline in milliseconds (unified-search cap ceiling)",
    },
  },
  required: ["enabled", "topK", "minScore", "maxTokens",] as const,
} as const;
