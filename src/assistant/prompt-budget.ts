// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Prompt budget helpers — token-budget enforcement and message reordering
 * for the prompt assembler.
 *
 * Extracted from prompt-assembler.ts so the assembler class stays focused
 * on orchestration and the size gate stays green.
 */

import { ContextCompactor, } from "../generation/context-compactor";
import { defaultTokenCount, } from "../generation/context-window-config";
import type { GenerationMessage, } from "../generation/gen-types-options";
import { PRIORITY, SECTION_LOSSLESSNESS, } from "./prompt/types";
import type { Losslessness, PromptSectionReport, } from "./prompt/types";
import { wrapSection, } from "./xml-utils";

/**
 * Compact conversation history when prompt exceeds token budget.
 *
 * After the assembler drops low-priority sections, if the remaining messages
 * still exceed the budget, the ContextCompactor summarizes the older messages
 * (all but the last 10) into a single system message.
 * @param messages - Assembled message list (mutated in place)
 * @param tokenBudget - Maximum token budget
 * @returns Result object: `compacted` flags whether compaction occurred,
 *   `summary` carries the summary text when it did, and `compactedTokens`
 *   is the total token count removed from the message list (0 when nothing
 *   was compacted).
 */
export async function compactPromptHistory(
  messages: GenerationMessage[],
  tokenBudget: number,
): Promise<{ compacted: boolean; summary?: string; compactedTokens: number }> {
  const compactor = new ContextCompactor({ threshold: 0.85, keepLast: 10, },);
  const total = compactor.totalTokens(messages,);
  if (total <= tokenBudget * 0.85) {
    return { compacted: false, compactedTokens: 0, };
  }

  const {
    messages: compacted,
    compacted: didCompact,
    summary,
  } = await compactor.compact(messages, tokenBudget,);

  if (!didCompact) {
    return { compacted: false, compactedTokens: 0, };
  }

  // Replace the message list contents with the compacted version
  messages.length = 0;
  messages.push(...compacted,);
  return {
    compacted: true,
    summary,
    compactedTokens: Math.max(0, total - compactor.totalTokens(messages,),),
  };
}

/**
 * Drop sections until the assembled prompt fits the budget and report what
 * was removed (TASK-ctx-metrics compression metadata).
 * @param sections
 * @param tokenBudget
 * @param totalTokens
 * @returns The remaining token total plus drop accounting
 */
export function applyBudgetDrops(
  sections: PromptSectionReport[],
  tokenBudget: number,
  totalTokens: number,
): { totalTokens: number; droppedTokens: number; droppedSections: string[] } {
  const droppedSections: string[] = [];
  let remaining = totalTokens;
  if (totalTokens > tokenBudget) {
    const beforeDrop = totalTokens;
    remaining = dropOverBudgetSections(sections, tokenBudget, totalTokens,);
    for (const s of sections) {
      if (s.dropped) { droppedSections.push(s.name,); }
    }

    return {
      totalTokens: remaining,
      droppedTokens: beforeDrop - remaining,
      droppedSections,
    };
  }

  return { totalTokens: remaining, droppedTokens: 0, droppedSections, };
}

/** Marker prefixed to a partially trimmed history message. */
const TRUNCATION_MARKER = "…[truncated]\n";
/** Estimated tokens the bare marker costs. */
const TRUNCATION_MARKER_TOKENS = defaultTokenCount(TRUNCATION_MARKER,);

/** Grapheme segmenter when the runtime provides one (Bun does); else codepoints. */
const GRAPHEME_SEGMENTER: Intl.Segmenter | undefined = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "grapheme", },)
  : undefined;

/**
 * Keep the newest `maxChars` UTF-16 units of `text` without splitting a
 * grapheme cluster (ZWJ emoji, flags, combining marks) or a surrogate pair.
 * A cluster cut by the boundary is dropped whole, so the result never
 * exceeds `maxChars`. Falls back to surrogate-only handling when the
 * runtime has no `Intl.Segmenter`.
 * @param text
 * @param maxChars
 * @returns the tail of `text`
 */
function tailWithinChars(text: string, maxChars: number,): string {
  if (maxChars <= 0) { return ""; }
  if (text.length <= maxChars) { return text; }
  let start = text.length - maxChars;
  const code = text.charCodeAt(start,);
  if (code >= 0xDC00 && code <= 0xDFFF) { start += 1; }
  if (GRAPHEME_SEGMENTER) {
    // Snap forward to the next grapheme boundary; if the cut is inside the
    // last cluster there is no boundary left and the tail becomes empty.
    let boundary = text.length;
    for (const segment of GRAPHEME_SEGMENTER.segment(text,)) {
      if (segment.index >= start) {
        boundary = segment.index;
        break;
      }
    }

    start = boundary;
  }

  return text.slice(start,);
}

/**
 * Trim one history message to at most `targetTokens` estimated tokens,
 * keeping its newest content and prefixing the truncation marker. When the
 * target cannot hold the marker plus any content, the bare marker is kept
 * (the shortest representable truncation) rather than dropping the turn.
 * @param content
 * @param targetTokens
 * @returns the trimmed content
 */
function truncateToTokens(content: string, targetTokens: number,): string {
  const maxChars = Math.max(0, targetTokens * 4,);
  if (maxChars <= TRUNCATION_MARKER.length) { return TRUNCATION_MARKER; }
  return TRUNCATION_MARKER + tailWithinChars(content, maxChars - TRUNCATION_MARKER.length,);
}

/**
 * Trim the OLDEST conversation-history messages until the prompt fits.
 *
 * Rank-0 sections are immune to {@link dropOverBudgetSections} by design, so
 * a long chat history alone can still exceed the total budget. `sections` and
 * `messages` are 1:1 lockstep and history arrives oldest-first, so walking
 * forward drops the oldest turns first and keeps the most recent exchange.
 *
 * When dropping whole turns is still not enough (the newest surviving turn
 * alone overflows), that boundary message is PARTIALLY trimmed instead of
 * dropped: its oldest content is cut, its newest content kept, and the
 * truncation marker prepended. The newest turn is therefore never fully
 * dropped in favour of older text. Its section report is updated in lockstep
 * (`chars`/`tokens`) so `sections[i]` still describes `messages[i]`.
 *
 * Truncation keeps the TAIL: the boundary turn is the oldest retained one, so
 * its tail is the part contiguous with the newer kept turns, and when it is
 * the newest turn the tail is the most recent context. The marker is prefixed
 * because the omitted part is the older prefix. When the budget cannot even
 * hold the marker, the bare marker is kept.
 *
 * This function only reclaims chat-history tokens, so it cannot make the
 * prompt fit when rank-0 non-history sections alone already exceed the
 * budget. The invariant after trimming is
 * `totalTokens <= max(tokenBudget, nonHistoryTokens + markerTokens)`: history
 * is either trimmed under budget or reduced to the bare marker, and any
 * remaining excess is exactly what non-history content (plus the marker)
 * costs beyond the budget.
 * @param messages
 * @param sections
 * @param totalTokens
 * @param tokenBudget
 * @returns the remaining token total, the trimmed token count, and the
 *   section names dropped whole (one `"chatHistory"` entry per dropped turn)
 */
export function trimHistoryToBudget(
  messages: GenerationMessage[],
  sections: PromptSectionReport[],
  totalTokens: number,
  tokenBudget: number,
): { totalTokens: number; droppedTokens: number; droppedSections: string[] } {
  let remaining = totalTokens;
  let droppedTokens = 0;
  const droppedSections: string[] = [];
  if (remaining <= tokenBudget) {
    return { totalTokens: remaining, droppedTokens, droppedSections, };
  }

  const history: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    const section = sections[i];
    if (section && !section.dropped && section.name === "chatHistory") { history.push(i,); }
  }

  // Drop oldest turns whole while a newer turn still remains.
  let firstKept = 0;
  while (remaining > tokenBudget && history.length - firstKept > 1) {
    const section = sections[history[firstKept]!]!;
    section.dropped = true;
    remaining -= section.tokens;
    droppedTokens += section.tokens;
    droppedSections.push(section.name,);
    firstKept++;
  }

  // The newest surviving turn is never dropped whole: split it instead.
  if (remaining > tokenBudget && firstKept < history.length) {
    const index = history[firstKept]!;
    const section = sections[index]!;
    const message = messages[index]!;
    if (section.tokens > TRUNCATION_MARKER_TOKENS) {
      const targetTokens = section.tokens - (remaining - tokenBudget);
      const content = truncateToTokens(message.content, targetTokens,);
      const tokens = defaultTokenCount(content,);
      const reclaimed = section.tokens - tokens;
      message.content = content;
      section.chars = content.length;
      section.tokens = tokens;
      remaining -= reclaimed;
      droppedTokens += reclaimed;
    }
  }

  return { totalTokens: remaining, droppedTokens, droppedSections, };
}

/**
 * Drop sections until the assembled prompt fits the budget.
 *
 * Lossy-tier sections drop FIRST, then lossless ones — within each tier,
 * in descending priority order. Rank-0 and unknown-name sections stay
 * immune from dropping entirely.
 * @param sections
 * @param tokenBudget
 * @param totalTokens
 * @param priorityOf - priority lookup by section name (unknown names score
 *   `?? 0`, fail the `> 0` gate, and stay immune from dropping per
 *   the prompt-budget.test.ts contract)
 * @param losslessnessOf - tier lookup by section name (defaults to the
 *   SECTION_LOSSLESSNESS contract; unknown names default to `lossless`)
 * @returns the remaining token total after dropping
 */
export function dropOverBudgetSections(
  sections: PromptSectionReport[],
  tokenBudget: number,
  totalTokens: number,
  // `?? 0`, not a high default: unknown section names fail the `> 0` gate
  // and stay immune from dropping (contract: prompt-budget.test.ts). The
  // template-library refactor briefly defaulted to 99, which made any
  // unknown/renamed section name drop FIRST.
  priorityOf: (name: string,) => number = (name,) => PRIORITY[name as keyof typeof PRIORITY] ?? 0,
  losslessnessOf: (name: string,) => Losslessness = (name,) =>
    SECTION_LOSSLESSNESS[name as keyof typeof SECTION_LOSSLESSNESS] ?? "lossless",
): number {
  const ordered: (PromptSectionReport & { index: number })[] = [];
  for (const [si, s,] of sections.entries()) {
    if (s.dropped) { continue; }
    if (priorityOf(s.name,) > 0) {
      ordered.push({ ...s, index: si, },);
    }
  }

  // Tier contract: lossy tiers exhaust their slack before any lossless tier
  // loses a member; within a tier, higher rank (= more disposable) drops first.
  const dropOrder: Record<Losslessness, number> = { lossy: 0, lossless: 1, };
  ordered.sort((a, b,) => {
    const tierDiff = dropOrder[losslessnessOf(a.name,)] - dropOrder[losslessnessOf(b.name,)];
    if (tierDiff !== 0) { return tierDiff; }
    return priorityOf(b.name,) - priorityOf(a.name,);
  },);

  let remaining = totalTokens;
  for (const section of ordered) {
    if (remaining <= tokenBudget) { break; }
    section.dropped = true;
    sections[section.index]!.dropped = true;
    remaining -= section.tokens;
  }

  return remaining;
}

/**
 * Reorder assembled messages: dropped sections removed, system messages
 * spliced to the front (Jinja chat templates require all system messages
 * before any user/assistant message).
 *
 * `sections` and `messages` are 1:1 lockstep, so a dropped section means the
 * message at the same index is dropped too.
 * @param messages
 * @param sections
 * @returns void
 */
export function reorderPromptMessages(
  messages: GenerationMessage[],
  sections: PromptSectionReport[],
): GenerationMessage[] {
  const finalMessages: GenerationMessage[] = [];
  let sysEnd = 0;
  for (const [i, msg,] of messages.entries()) {
    if (sections[i]?.dropped) { continue; }
    if (msg.role === "system") {
      finalMessages.splice(sysEnd++, 0, msg,);
    } else {
      finalMessages.push(msg,);
    }
  }

  return finalMessages;
}

/**
 * Cap a prior-run recall prefix into a stable leading band.
 *
 * Summaries are newest first; the wrapper and the kept lines are byte-stable
 * across turns, and older summaries collapse to one count line. Nothing here
 * touches the generic chat-compaction path.
 * @param prefix - wrapped prefix from `buildHarnessMemoryPrefix`
 * @param tokenBudget - maximum tokens for the band
 * @returns the capped prefix, or "" when there was none
 */
export function compactHarnessRecallPrefix(prefix: string, tokenBudget: number,): string {
  if (!prefix) { return ""; }
  const match = /^<prior-harness-runs>\s*([\s\S]*?)\s*<\/prior-harness-runs>$/.exec(prefix.trim(),);
  if (!match) { return prefix; }

  const lines = (match[1] ?? "").split("\n",).map((line,) => line.trim()).filter((line,) => line.length > 0);
  const kept: string[] = [];
  let tokens = defaultTokenCount("<prior-harness-runs></prior-harness-runs>",);
  for (const line of lines) {
    const cost = defaultTokenCount(line,);
    if (kept.length > 0 && tokens + cost > tokenBudget) { break; }
    kept.push(line,);
    tokens += cost;
  }

  if (kept.length === lines.length) { return prefix; }
  const omitted = lines.length - kept.length;
  return wrapSection(
    "prior-harness-runs",
    `${kept.join("\n",)}\n- ${omitted} older run${omitted === 1 ? "" : "s"} omitted`,
  );
}
