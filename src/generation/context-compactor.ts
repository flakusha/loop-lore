// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/generation/context-compactor.ts
//
// Context window compaction. When an assembled prompt crosses the
// configured fill threshold, the older half of the conversation history
// is summarized and injected as a single `[Conversation Summary]` system
// message. The most recent `keepLast` messages are always preserved so
// the model keeps short-term context.
//
// Summarization is pluggable: pass a `Summarizer` to use an LLM; by
// default an extractive fallback (no network) keeps the feature usable
// without external dependencies.

import { estimateTokens, } from "../chat/token-utils";
import { DEFAULT_CONTEXT_WINDOW, } from "./context-window-config";
import type { GenerationMessage, } from "./gen-types-options";

/** */
export interface CompactResult {
  messages: GenerationMessage[];
  compacted: boolean;
  summary?: string;
  droppedTokens: number;
}

/** */
export type Summarizer = (segments: string[],) => Promise<string> | string;

/** */
export interface ContextCompactorOptions {
  /** Compact once prompt exceeds this fraction of the budget. */
  threshold?: number;
  /** Always keep this many most-recent messages untouched. */
  keepLast?: number;
  /** Custom summarizer (defaults to extractive fallback). */
  summarizer?: Summarizer;
}

/** What a compaction would fold, before any summary is produced. */
export interface CompactionPlan {
  /** System instruction messages, preserved verbatim. */
  system: GenerationMessage[];
  /** Conversation messages folded into the summary. */
  older: GenerationMessage[];
  /** Most-recent messages kept untouched. */
  keep: GenerationMessage[];
}

const SUMMARY_ROLE = "system" as const;
const SUMMARY_PREFIX = "[Conversation Summary]";

/**
 * Compacts conversation history to fit a token budget.
 */
export class ContextCompactor {
  private readonly threshold: number;
  private readonly keepLast: number;
  private readonly summarizer: Summarizer;

  /**
   * @param options
   */
  constructor(options: ContextCompactorOptions = {},) {
    this.threshold = options.threshold ?? DEFAULT_CONTEXT_WINDOW.compressionThreshold;
    this.keepLast = options.keepLast ?? DEFAULT_CONTEXT_WINDOW.minRecentMessages;
    this.summarizer = options.summarizer ?? extractiveSummarize;
  }

  /**
   * Total estimated tokens across a message list.
   * @param messages
   * @returns The summed token estimate over every message content.
   */
  totalTokens(messages: GenerationMessage[],): number {
    let sum = 0;
    for (const m of messages) { sum += estimateTokens(m.content ?? "",); }
    return sum;
  }

  /**
   * Decide what a compaction would fold, without summarizing. Returns null
   * when the prompt is under threshold or there is nothing to fold.
   * @param messages
   * @param tokenBudget
   * @returns the fold plan, or null when no compaction applies
   */
  plan(messages: GenerationMessage[], tokenBudget: number,): CompactionPlan | null {
    const total = this.totalTokens(messages,);
    if (total <= tokenBudget * this.threshold || messages.length <= this.keepLast) { return null; }

    // System messages carry character / lore / policy instructions: never
    // fold them into an extractive digest. Preserve them verbatim and compact
    // only the conversation after them (CG-01).
    const system = messages.filter((m,) => m.role === "system");
    const rest = messages.filter((m,) => m.role !== "system");
    const keep = rest.slice(-this.keepLast,);
    const older = rest.slice(0, rest.length - this.keepLast,);
    if (older.length === 0) { return null; }
    return { system, older, keep, };
  }

  /**
   * Summarize the folded window through the configured summarizer.
   * @param messages - messages to fold (the plan older window)
   * @returns summary text
   */
  async summarize(messages: GenerationMessage[],): Promise<string> {
    const segments = Array.from(messages, (m,) => `${m.role}: ${m.content ?? ""}`,);
    return this.summarizer(segments,);
  }

  /**
   * Assemble the compacted list for an already-computed summary.
   * @param plan - fold plan from {@link plan}
   * @param summary - summary text, reused or freshly computed
   * @returns the compacted result
   */
  applyPlan(plan: CompactionPlan, summary: string,): CompactResult {
    const summaryMessage: GenerationMessage = {
      role: SUMMARY_ROLE,
      content: `${SUMMARY_PREFIX}\n${summary}`,
      cacheBand: "conversation",
    };

    return {
      messages: [...plan.system, summaryMessage, ...plan.keep,],
      compacted: true,
      summary,
      droppedTokens: this.totalTokens(plan.older,),
    };
  }

  /**
   * Returns a compacted message list. If under threshold, input is
   * returned unchanged (compacted: false).
   * @param messages
   * @param tokenBudget
   * @returns The original list untouched when under threshold, otherwise the
   *   trimmed list with older turns replaced by one summary message.
   */
  async compact(messages: GenerationMessage[], tokenBudget: number,): Promise<CompactResult> {
    const plan = this.plan(messages, tokenBudget,);
    if (!plan) { return { messages, compacted: false, droppedTokens: 0, }; }
    return this.applyPlan(plan, await this.summarize(plan.older,),);
  }
}

/**
 * Extractive fallback: keeps the opening context, an even sample of the
 * middle band and the final stretch, trimmed symmetrically to a sane size.
 * No LLM required.
 * @param segments
 * @returns joined excerpt
 */
export function extractiveSummarize(segments: string[],): string {
  if (segments.length === 0) { return "(no earlier context)"; }
  const MAX = 2000;
  const headCount = Math.ceil(segments.length * 0.3,);
  const tailCount = Math.ceil(segments.length * 0.2,);
  const head = segments.slice(0, headCount,);
  const tail = segments.slice(segments.length - tailCount,);
  // The middle band was previously discarded entirely; sample it evenly so a
  // long fold keeps its turning points instead of only its first and last few.
  const middle = segments.slice(headCount, segments.length - tailCount,);
  const step = Math.max(1, Math.ceil(middle.length / 5,),);
  const middleSample = middle.filter((_, i,) => i % step === 0);
  const joined = [...head, ...middleSample, ...tail,].join("\n",);
  // Symmetric trim: keep both ends so the tail is never the part that is lost.
  return joined.length > MAX
    ? `${joined.slice(0, MAX / 2,)}…${joined.slice(-MAX / 2,)}`
    : joined;
}
