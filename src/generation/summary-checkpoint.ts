// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 310

/**
 * Branch-pinned summary checkpoints (pyre #3).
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
 * Persistence: the checkpoint rides in `messages.metadata` under
 * `summary_checkpoint`, the same JSON-blob pattern as the quality
 * layerTrace stamp, merged without disturbing sibling keys. The chat
 * history section carries each row id on its GenerationMessage, so a
 * compaction can name the span it folded; {@link compactWithCheckpoint}
 * reads a valid checkpoint before summarizing and stamps a fresh one
 * after. Key = anchor row (hence chat) + span id range + branch id +
 * content hash: reuse needs all four unchanged, so an append, edit,
 * swipe or branch switch recomputes rather than leaking another
 * branch summary.
 */
import type { Kysely, } from "kysely";
import { createHash, type Hash, } from "node:crypto";
import { callAux, } from "../aux-pipeline/runner";
import type { Config, } from "../config/schema";
import { ModelRole, } from "../db/enums-core";
import type { DB, } from "../db/schema";
import { jsonParseOr, jsonStringifyOr, } from "../utils";
import { type CompactResult, ContextCompactor, extractiveSummarize, type Summarizer, } from "./context-compactor";
import type { GenerationMessage, } from "./gen-types-options";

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

/** A persisted checkpoint span derived from the messages a compaction folds. */
export interface CheckpointSpan {
  anchorId: string;
  spanStartId: string;
  /** Span messages in prompt order, with their content for hashing. */
  messages: CheckpointMessageInput[];
}

/**
 * Derive the checkpoint span for a folded window. Returns null unless every
 * folded message carries a DB id: a partial span would let the summary cover
 * messages the hash cannot see.
 * @param messages - folded window from a compaction plan
 * @returns the span, or null when it cannot be keyed safely
 */
export function checkpointSpan(messages: readonly GenerationMessage[],): CheckpointSpan | null {
  if (messages.length === 0) { return null; }
  const inputs: CheckpointMessageInput[] = [];
  for (const m of messages) {
    if (!m.id) { return null; }
    inputs.push({ id: m.id, content: m.content ?? "", },);
  }

  const first = inputs[0]!;
  const last = inputs[inputs.length - 1]!;
  return { anchorId: last.id, spanStartId: first.id, messages: inputs, };
}

/**
 * Read the checkpoint stamped on a message row, if any.
 * @param db
 * @param anchorMessageId
 * @returns the parsed checkpoint, or null
 */
export async function loadCheckpoint(
  db: Kysely<DB>,
  anchorMessageId: string,
): Promise<SummaryCheckpoint | null> {
  const row = await db
    .selectFrom("messages",)
    .select(["metadata",],)
    .where("id", "=", anchorMessageId,)
    .executeTakeFirst();

  return row ? checkpointFromMetadata(row.metadata,) : null;
}

/**
 * Stamp a checkpoint onto its anchor row, preserving sibling metadata keys.
 * @param db
 * @param checkpoint
 * @returns true when the anchor row was updated
 */
export async function saveCheckpoint(
  db: Kysely<DB>,
  checkpoint: SummaryCheckpoint,
): Promise<boolean> {
  return db.transaction().execute(async (tx,) => {
    const row = await tx
      .selectFrom("messages",)
      .select(["metadata",],)
      .where("id", "=", checkpoint.anchorMessageId,)
      .executeTakeFirst();

    if (!row) { return false; }
    await tx
      .updateTable("messages",)
      .set({ metadata: withCheckpointMetadata(row.metadata, checkpoint,), },)
      .where("id", "=", checkpoint.anchorMessageId,)
      .execute();

    return true;
  },);
}

/**
 * Find a checkpoint reusable for `span` on `branchId`. Every axis must match:
 * anchor, span start, branch, and the span content hash. A checkpoint from a
 * different branch is never returned.
 * @param db
 * @param span
 * @param branchId - active branch, when known
 * @returns the reusable checkpoint, or null
 */
export async function findReusableCheckpoint(
  db: Kysely<DB>,
  span: CheckpointSpan,
  branchId?: string,
): Promise<SummaryCheckpoint | null> {
  const checkpoint = await loadCheckpoint(db, span.anchorId,);
  if (!checkpoint) { return null; }
  if (checkpoint.anchorMessageId !== span.anchorId) { return null; }
  if (checkpoint.spanStartId !== span.spanStartId) { return null; }
  if ((checkpoint.branchId ?? null) !== (branchId ?? null)) { return null; }
  return isCheckpointValid(checkpoint, branchPrefixHash(span.messages,),) ? checkpoint : null;
}

/** Options for {@link compactWithCheckpoint}. */
export interface CheckpointCompactionOptions {
  database: Kysely<DB>;
  messages: GenerationMessage[];
  tokenBudget: number;
  /** Active branch; summaries from another branch are never reused. */
  branchId?: string;
  compactor?: ContextCompactor;
  /**
   * Application config; when given, the LLM summarizer is enabled using
   * `prompt.compactionModelRole` (general vs aux). Omitted: extractive.
   */
  config?: Config;
  /** Reject a compaction that does not shrink the prompt (default false). */
  requireShrink?: boolean;
}

/** Summary instructions for the LLM compaction fold. */
const COMPACTION_SYSTEM_PROMPT = [
  "Summarize the conversation for a role-playing chat so the story can continue.",
  "Keep character names, places, promises, revealed secrets and unresolved plot threads.",
  "Write one concise paragraph (max 200 words); do not invent events.",
].join(" ",);

/**
 * LLM-backed summarizer that degrades to the extractive fallback.
 * @param config - application config (model role selection)
 * @param db - Kysely handle for role resolution
 * @returns a Summarizer safe to hand to ContextCompactor
 */
function llmSummarizer(config: Config, db: Kysely<DB>,): Summarizer {
  const role = config.prompt.compactionModelRole === "general" ? ModelRole.Main : ModelRole.Auxiliary;
  return async (segments,) => {
    const result = await callAux("context-compaction", config, db, [
      { role: "system", content: COMPACTION_SYSTEM_PROMPT, },
      { role: "user", content: segments.join("\n",), },
    ], { role, },);

    // callAux returns null on any failure: keep the no-network fallback so a
    // missing provider never fails the generation path.
    return result?.content || extractiveSummarize(segments,);
  };
}

/**
 * Compact with a persisted-summary fast path.
 *
 * The folded window is summarized once and stamped on its anchor message as
 * `summary_checkpoint` (branch id + span ids + content hash). A later request
 * whose folded span, branch and content hash are unchanged reuses that text
 * instead of paying the summarizer again. Any append, edit, swipe or branch
 * switch changes one of the keys and falls back to recomputation; the
 * extractive fallback stays the default summarizer.
 * @param opts
 * @returns the compaction result (compacted: false when nothing applies)
 */
export async function compactWithCheckpoint(opts: CheckpointCompactionOptions,): Promise<CompactResult> {
  const compactor = opts.compactor ??
    new ContextCompactor(
      opts.config ? { summarizer: llmSummarizer(opts.config, opts.database,), } : {},
    );

  const plan = compactor.plan(opts.messages, opts.tokenBudget,);
  if (!plan) { return { messages: opts.messages, compacted: false, droppedTokens: 0, }; }

  const span = checkpointSpan(plan.older,);
  let summary: string | undefined;
  if (span) {
    summary = (await findReusableCheckpoint(opts.database, span, opts.branchId,))?.summary;
  }

  if (summary === undefined) {
    summary = await compactor.summarize(plan.older,);
    if (span) {
      await saveCheckpoint(
        opts.database,
        buildCheckpoint(span.messages, span.anchorId, span.spanStartId, summary, opts.branchId,),
      );
    }
  }

  const result = compactor.applyPlan(plan, summary,);
  if (
    opts.requireShrink &&
    compactor.totalTokens(result.messages,) >= compactor.totalTokens(opts.messages,)
  ) {
    return { messages: opts.messages, compacted: false, droppedTokens: 0, };
  }

  return result;
}

/**
 * Best-effort compaction: fold messages through {@link compactWithCheckpoint},
 * returning the input unchanged when nothing applies or summarizing fails.
 * @param database - Kysely handle
 * @param config - application config (undefined keeps the extractive summary)
 * @param messages - prompt messages
 * @param tokenBudget - effective context budget
 * @returns compacted messages, or the input
 */
export async function compactMessagesBestEffort(
  database: Kysely<DB>,
  config: Config | undefined,
  messages: GenerationMessage[],
  tokenBudget: number,
): Promise<GenerationMessage[]> {
  try {
    const compaction = await compactWithCheckpoint({ database, config, messages, tokenBudget, },);
    return compaction.compacted ? compaction.messages : messages;
  } catch {
    return messages;
  }
}
