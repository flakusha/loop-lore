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
 * (all but the configured keep-last window) into a single system message.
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
  const compactor = new ContextCompactor();
  const total = compactor.totalTokens(messages,);

  const {
    messages: compacted,
    compacted: didCompact,
    summary,
  } = await compactor.compact(messages, tokenBudget,);

  // Bail out when the compacted list is not smaller than the input: the
  // extractive summary can cost more than the short messages it replaced,
  // and a "compaction" that grows the prompt is worse than none.
  const afterTokens = compactor.totalTokens(compacted,);
  if (!didCompact || afterTokens >= total) {
    return { compacted: false, compactedTokens: 0, summary: undefined, };
  }

  // Replace the message list contents with the compacted version
  messages.length = 0;
  messages.push(...compacted,);
  return {
    compacted: true,
    summary,
    compactedTokens: total - afterTokens,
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

/**
 * Trim the OLDEST conversation-history messages until the prompt fits.
 *
 * Rank-0 sections are immune to {@link dropOverBudgetSections} by design, so
 * a long chat history alone can still exceed the total budget. `sections` and
 * `messages` are 1:1 lockstep and history arrives oldest-first, so walking
 * forward drops the oldest turns first. Every turn — including the newest —
 * is dropped WHOLE; history may become empty when the budget cannot hold
 * even the most recent exchange. No turn is ever partially cut.
 *
 * NOT taken (operator decision, kept as an experimental option behind a
 * future flag, not implemented): partial cut — keep the tail of the newest
 * turn when at least some context is required, prefixing a truncation
 * marker and updating the section report in lockstep.
 *
 * This function only reclaims chat-history tokens, so it cannot make the
 * prompt fit when rank-0 non-history sections alone already exceed the
 * budget; any remaining excess is exactly what that non-history content
 * costs beyond the budget and `overBudgetTokens` reports it downstream.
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

  // Drop oldest turns whole; the newest turn is dropped whole too when it
  // alone still exceeds the budget (never partially cut).
  let firstKept = 0;
  while (remaining > tokenBudget && firstKept < history.length) {
    const section = sections[history[firstKept]!]!;
    section.dropped = true;
    remaining -= section.tokens;
    droppedTokens += section.tokens;
    droppedSections.push(section.name,);
    firstKept++;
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
  const liveSections: PromptSectionReport[] = [];
  const droppedSections: PromptSectionReport[] = [];
  let sysEnd = 0;
  for (const [i, msg,] of messages.entries()) {
    const section = sections[i]!;
    if (section.dropped) {
      droppedSections.push(section,);
      continue;
    }

    if (msg.role === "system") {
      finalMessages.splice(sysEnd, 0, msg,);
      liveSections.splice(sysEnd, 0, section,);
      sysEnd++;
    } else {
      finalMessages.push(msg,);
      liveSections.push(section,);
    }
  }

  // Keep the report index-aligned with the messages it describes: live rows
  // in message order, dropped rows trailing.
  sections.length = 0;
  sections.push(...liveSections, ...droppedSections,);

  return finalMessages;
}

/**
 * Re-derive the section report after {@link ContextCompactor} rewrote the
 * message list, so the debug/metrics breakdown describes the prompt actually
 * sent: surviving messages get refreshed rows, the summary message gets its
 * own row, and folded rows stay visible as dropped.
 *
 * Precondition: `original` and `sections` are index-aligned (the assembler's
 * reorder keeps them in lockstep) and `compacted` reuses the surviving message
 * objects.
 * @param original - message list before compaction
 * @param sections - section report aligned with `original`
 * @param compacted - message list returned by the compactor
 * @returns the re-derived report
 */
export function reconcileSectionsAfterCompaction(
  original: readonly GenerationMessage[],
  sections: readonly PromptSectionReport[],
  compacted: readonly GenerationMessage[],
): PromptSectionReport[] {
  const byMessage = new Map<GenerationMessage, PromptSectionReport>();
  for (const [i, message,] of original.entries()) {
    const section = sections[i];
    if (section) { byMessage.set(message, section,); }
  }

  const survivors = new Set(compacted,);
  const report: PromptSectionReport[] = [];
  for (const message of compacted) {
    const section = byMessage.get(message,);
    const content = message.content ?? "";
    report.push({
      name: section?.name ?? "conversationSummary",
      chars: content.length,
      tokens: defaultTokenCount(content,),
      dropped: false,
    },);
  }

  for (const [i, message,] of original.entries()) {
    const section = sections[i];
    if (section && !survivors.has(message,)) { report.push({ ...section, dropped: true, },); }
  }

  return report;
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
