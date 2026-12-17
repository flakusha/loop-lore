// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Branch-pinned summary checkpoints (pyre #3, read-only first slice).
 *
 * A checkpoint persists one compactor summary keyed by its anchor message
 * and the content hash of the branch prefix ending at that anchor. It
 * covers only its own span (spanStartId..anchor); each checkpoint is
 * validated against the CURRENT branch walk, so an edit, insert or swipe
 * inside the prefix invalidates it, while divergence after the anchor
 * (fork/swipe past it) leaves it valid for its span. Checkpoints on
 * other branches are never deleted or rewritten by a lookup — validity
 * is computed, the record is untouched.
 *
 * Hash field choice: per message, sha256(id + sha256(content)). The id
 * detects insert/delete/fork/swipe-variant swaps; the content hash
 * detects in-place edits an id cannot see. `updated_at` is deliberately
 * NOT hashed: it changes on non-content touches (false invalidation)
 * and keeps second-granularity, so an edit within the same second could
 * pass undetected. Content bytes are the ground truth edits change.
 *
 * Persistence route (prepared, not yet wired): the checkpoint rides in
 * `messages.metadata` under `summary_checkpoint`, the same JSON-blob
 * pattern as the quality layerTrace stamp, merged without disturbing
 * sibling keys. Live stamping is blocked today because the compaction
 * call sites only see `GenerationMessage[]` — no message ids or
 * metadata survive prompt assembly (chatHistorySection selects neither
 * `id` nor `metadata`), and `compactPromptHistory` has no DB handle.
 * Consumption (injecting a valid checkpoint) is likewise a follow-up:
 * this module computes validity only and changes no prompt behaviour.
 */
import { createHash, type Hash, } from "node:crypto";
import { jsonParseOr, jsonStringifyOr, } from "../utils";

// ponytail: hard cap matching the extractive summarizer's own MAX, so a
// stored checkpoint never exceeds what the ephemeral summary would have
// been; raise only alongside a retention policy.
export const MAX_CHECKPOINT_SUMMARY_CHARS = 2000;

/** Metadata key the checkpoint blob lives under in `messages.metadata`. */
export const SUMMARY_CHECKPOINT_METADATA_KEY = "summary_checkpoint";

/** One persisted summary checkpoint, stamped on its anchor message row. */
export interface SummaryCheckpoint {
  anchorMessageId: string;
  branchId?: string;
  prefixHash: string;
  spanStartId: string;
  /** Inclusive end of the covered span — always the anchor itself. */
  spanEndId: string;
  summary: string;
}

/** Minimal branch-walk message shape the hash/lookup need. */
export interface CheckpointMessageInput {
  id: string;
  content?: string | null;
  /** JSON text of `messages.metadata`, when known. */
  metadata?: string | null;
}

/**
 * Stable content hash over the ordered (id, content-hash) sequence.
 * @param messages - branch walk in root-to-tip order
 * @returns hex sha256 digest
 */
export function branchPrefixHash(
  messages: readonly CheckpointMessageInput[],
): string {
  const hash = createHash("sha256",);
  for (const m of messages) { appendFrame(hash, m,); }
  return hash.digest("hex",);
}

/**
 * Prefix hash up to and including `anchorId`, or null when the anchor is
 * not on this walk (e.g. an abandoned-branch message).
 * @param messages - branch walk in root-to-tip order
 * @param anchorId - message the checkpoint is pinned to
 * @returns hex sha256 digest, or null when absent
 */
export function branchPrefixHashAt(
  messages: readonly CheckpointMessageInput[],
  anchorId: string,
): string | null {
  const hash = createHash("sha256",);
  for (const m of messages) {
    appendFrame(hash, m,);
    if (m.id === anchorId) { return hash.digest("hex",); }
  }

  return null;
}

/**
 * Build the checkpoint a compactor run would stamp on `anchorId`.
 * spanEndId is the anchor; the covered span is spanStartId..anchor.
 * @param messages - branch walk containing the anchor
 * @param anchorId - last message the summary covers
 * @param spanStartId - first message the summary covers
 * @param summary - compactor summary text (capped)
 * @param branchId - owning branch, when known
 * @throws when the anchor is not on the walk
 * @returns the capped checkpoint record
 */
export function buildCheckpoint(
  messages: readonly CheckpointMessageInput[],
  anchorId: string,
  spanStartId: string,
  summary: string,
  branchId?: string,
): SummaryCheckpoint {
  const prefixHash = branchPrefixHashAt(messages, anchorId,);
  if (prefixHash === null) {
    throw new Error(`checkpoint anchor not on branch walk: ${anchorId}`,);
  }

  return {
    anchorMessageId: anchorId,
    ...(branchId ? { branchId, } : {}),
    prefixHash,
    spanStartId,
    spanEndId: anchorId,
    summary: capSummary(summary,),
  };
}

/**
 * Span-only validity: the checkpoint is reusable iff the current branch
 * prefix ending at its anchor still hashes to the stamped value.
 * @param checkpoint - stamped record
 * @param currentPrefixHash - `branchPrefixHashAt` for its anchor now
 * @returns true when the prefix is byte-identical to stamp time
 */
export function isCheckpointValid(
  checkpoint: SummaryCheckpoint,
  currentPrefixHash: string,
): boolean {
  return checkpoint.prefixHash === currentPrefixHash;
}

/**
 * Latest valid checkpoint on this branch walk, or null. A checkpoint is
 * only considered at its own anchor message; when `branchId` is given,
 * checkpoints stamped for a different branch are skipped (never
 * mutated). Read-only: nothing is injected or deleted here.
 * @param messages - branch walk in root-to-tip order
 * @param branchId - branch to restrict to, when known
 * @returns the newest valid checkpoint, or null
 */
export function findValidCheckpoint(
  messages: readonly CheckpointMessageInput[],
  branchId?: string,
): SummaryCheckpoint | null {
  const hash = createHash("sha256",);
  let latest: SummaryCheckpoint | null = null;
  for (const m of messages) {
    appendFrame(hash, m,);
    const checkpoint = checkpointFromMetadata(m.metadata,);
    if (!checkpoint || checkpoint.anchorMessageId !== m.id) { continue; }
    if (branchId && checkpoint.branchId && checkpoint.branchId !== branchId) {
      continue;
    }

    if (isCheckpointValid(checkpoint, hash.copy().digest("hex",),)) {
      latest = checkpoint;
    }
  }

  return latest;
}

/**
 * Parse the checkpoint blob out of a `messages.metadata` JSON document.
 * @param metadata - raw metadata text, or null
 * @returns the checkpoint, or null when absent/malformed
 */
export function checkpointFromMetadata(
  metadata: string | null | undefined,
): SummaryCheckpoint | null {
  if (!metadata) { return null; }
  const doc = jsonParseOr<Record<string, unknown>>(metadata, {},);
  const raw = doc[SUMMARY_CHECKPOINT_METADATA_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw,)) { return null; }
  const r = raw as Record<string, unknown>;
  const str = (v: unknown,): string | undefined => typeof v === "string" && v.length > 0 ? v : undefined;
  const anchorMessageId = str(r.anchorMessageId,);
  const prefixHash = str(r.prefixHash,);
  const spanStartId = str(r.spanStartId,);
  const spanEndId = str(r.spanEndId,);
  if (!anchorMessageId || !prefixHash || !spanStartId || !spanEndId) {
    return null;
  }

  if (typeof r.summary !== "string") { return null; }
  const branchId = str(r.branchId,);
  return {
    anchorMessageId,
    ...(branchId ? { branchId, } : {}),
    prefixHash,
    spanStartId,
    spanEndId,
    summary: capSummary(r.summary,),
  };
}

/**
 * Merge a checkpoint into a `messages.metadata` JSON document, preserving
 * sibling keys (e.g. `quality`). The summary is capped on the way in.
 * @param metadata - existing metadata text, or null
 * @param checkpoint - record to stamp on the anchor row
 * @returns updated metadata JSON text
 */
export function withCheckpointMetadata(
  metadata: string | null | undefined,
  checkpoint: SummaryCheckpoint,
): string {
  const doc = metadata
    ? jsonParseOr<Record<string, unknown>>(metadata, {},)
    : {};

  doc[SUMMARY_CHECKPOINT_METADATA_KEY] = {
    ...checkpoint,
    summary: capSummary(checkpoint.summary,),
  };

  return jsonStringifyOr(doc, "{}",);
}

/**
 * @param hash
 * @param m
 */
function appendFrame(hash: Hash, m: CheckpointMessageInput,): void {
  const contentHash = createHash("sha256",)
    .update(m.content ?? "", "utf8",)
    .digest("hex",);

  hash.update(`${m.id}\0${contentHash}\0`, "utf8",);
}

/**
 * @param summary
 * @returns summary truncated to MAX_CHECKPOINT_SUMMARY_CHARS
 */
function capSummary(summary: string,): string {
  return summary.length > MAX_CHECKPOINT_SUMMARY_CHARS
    ? summary.slice(0, MAX_CHECKPOINT_SUMMARY_CHARS,)
    : summary;
}
