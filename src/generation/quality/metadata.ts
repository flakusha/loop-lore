// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Quality metric payloads written next to a generated message (FEAT-062).
 *
 * The blob lives under `messages.metadata.quality` because no dedicated
 * column exists for it: `generation_attempts.repetition_score` already means
 * something else (the streaming detector's similarity score) and reusing it
 * would corrupt the cancellation semantics.
 *
 * Latency and throughput are NOT part of this blob: the `messages` table
 * already has dedicated `generation_time_ms` / `tokens_per_second` columns
 * for them, and duplicating them in JSON would let the two disagree.
 */
import { toolCatalogStamp, } from "../../harness/tool-catalog";
import { safeJsonStringify, } from "../../utils";

/** How a message row came to exist (wave2 #1 provenance). Absent on
 * pre-feature rows and non-generation inserts (absent = the null semantic). */
export type InsertKind = "generated" | "director" | "coauthor" | "manual";

/** One persisted section row: names/counts only, never content (wave2 #2). */
export interface PersistedSectionTrace {
  name: string;
  chars: number;
  tokens: number;
  dropped: boolean;
}

/** Bounded per-assembly layer trace stamped beside the quality signals. */
export interface PersistedLayerTrace {
  sections: PersistedSectionTrace[];
  /** True when the section list was cut at MAX_PERSISTED_SECTIONS. */
  truncated?: boolean;
  /** Compaction/budget note: counts only, summary text is never persisted. */
  compression?: {
    droppedTokens: number;
    droppedSections: string[];
    compacted: boolean;
    compactedTokens: number;
    overBudgetTokens?: number;
  };
}

// ponytail: hard cap on persisted sections per message (about 64 short rows);
// storage stays bounded. Raise only alongside a retention policy.
export const MAX_PERSISTED_SECTIONS = 64;

/** Recorded quality signals for a single generation. */
export interface QualityMetrics {
  /** Trigram repetition rate, 0..1 (0 when the text has no trigrams). */
  repetitionRate: number;
  /** Raw provider finish reason: stop, length, error or cancelled. */
  finishReason: string;
  /** Prompt preset/template name, when the caller knows it (wave2 #1). */
  presetName?: string;
  /** How this row was inserted (wave2 #1). Absent = unknown/non-generated. */
  insertKind?: InsertKind;
  /** Bounded per-assembly layer trace: names/counts only (wave2 #2). */
  layerTrace?: PersistedLayerTrace;
}

/**
 * Project an assembly report onto the persisted, bounded trace shape:
 * section names/counts/dropped flags plus the compression note. The
 * compression summary text is deliberately dropped (counts only, so
 * no message content or secret can leak into persisted metadata).
 * @param sections - per-section report from the assembly
 * @param compression - compression metadata, when the assembly produced it
 * @returns the bounded trace (cut at MAX_PERSISTED_SECTIONS)
 */
export function layerTraceFromAssembly(
  sections: readonly PersistedSectionTrace[],
  compression?: {
    droppedTokens: number;
    droppedSections: readonly string[];
    compacted: boolean;
    compactedTokens: number;
    overBudgetTokens?: number;
    summary?: string;
  },
): PersistedLayerTrace {
  return {
    sections: sections.slice(0, MAX_PERSISTED_SECTIONS,).map((s,) => ({
      name: s.name,
      chars: s.chars,
      tokens: s.tokens,
      dropped: s.dropped,
    })),
    ...(sections.length > MAX_PERSISTED_SECTIONS ? { truncated: true, } : {}),
    ...(compression
      ? {
        compression: {
          droppedTokens: compression.droppedTokens,
          droppedSections: [...compression.droppedSections,].slice(0, MAX_PERSISTED_SECTIONS,),
          compacted: compression.compacted,
          compactedTokens: compression.compactedTokens,
          ...(compression.overBudgetTokens !== undefined
            ? { overBudgetTokens: compression.overBudgetTokens, }
            : {}),
        },
      }
      : {}),
  };
}

/** Key under which the quality blob is stored in `messages.metadata`. */
export const QUALITY_METADATA_KEY = "quality";

/**
 * Serialize the quality blob for `json_set` merges.
 * @param metrics - the recorded quality signals
 * @returns JSON text of the blob itself (not wrapped in the quality key)
 */
export function qualityMetricsJson(metrics: QualityMetrics,): string {
  const r = safeJsonStringify(metrics,);
  return r.ok ? r.value : "{}";
}

/**
 * Serialize a full metadata document for a freshly inserted message row.
 * @param metrics - the recorded quality signals
 * @returns JSON text of `{ quality: {...}, tool_catalog: {...} }`
 */
export function buildQualityMetadata(metrics: QualityMetrics,): string {
  const r = safeJsonStringify({
    [QUALITY_METADATA_KEY]: metrics,
    tool_catalog: toolCatalogStamp(),
  },);

  return r.ok ? r.value : "{}";
}
