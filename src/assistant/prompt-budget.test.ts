// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for prompt token-budget trimming and message reordering.
 *
 * `dropOverBudgetSections` drops lossy-tier sections first (then lossless
 * by rank), never drops priority-0 sections, and keeps messages 1:1 with
 * kept sections. `compactPromptHistory` is local (extractive summary, no LLM).
 */
import { describe, expect, test, } from "bun:test";
import { estimateTokens, } from "../chat/token-utils";
import { ContextCompactor, } from "../generation/context-compactor";
import type { GenerationMessage, } from "../generation/gen-types-options";
import {
  applyBudgetDrops,
  compactHarnessRecallPrefix,
  compactPromptHistory,
  dropOverBudgetSections,
  reconcileSectionsAfterCompaction,
  reorderPromptMessages,
  trimHistoryToBudget,
} from "./prompt-budget";
import { SECTION_LOSSLESSNESS, } from "./prompt/types";
import type { PromptSectionReport, } from "./prompt/types";

function msg(role: GenerationMessage["role"], content: string,): GenerationMessage {
  return { role, content, };
}

function section(name: string, tokens: number, dropped = false,): PromptSectionReport {
  return { name, chars: tokens * 4, tokens, dropped, };
}

// TASK-ctx-tier-model: the lossless/lossy contract every section is tagged with.
describe("SECTION_LOSSLESSNESS", () => {
  test("lossy tiers are exactly the selection-capped sections", () => {
    expect(SECTION_LOSSLESSNESS.lore,).toBe("lossy",);
    expect(SECTION_LOSSLESSNESS.memories,).toBe("lossy",);
    expect(SECTION_LOSSLESSNESS.recentEvents,).toBe("lossy",);
  });

  test("recent chat history and behavior-critical sections are lossless", () => {
    expect(SECTION_LOSSLESSNESS.chatHistory,).toBe("lossless",);
    expect(SECTION_LOSSLESSNESS.system,).toBe("lossless",);
    expect(SECTION_LOSSLESSNESS.storyContext,).toBe("lossless",);
    expect(SECTION_LOSSLESSNESS.authorNote,).toBe("lossless",);
  });
});

// TASK-ctx-metrics: drop accounting for compression metadata.
describe("applyBudgetDrops", () => {
  test("reports dropped tokens and lossy-first section order", () => {
    const sections = [
      section("system", 100,),
      section("memories", 100,),
      section("lore", 50,),
      section("examples", 200,),
    ];

    // Total 450, budget 300: lossy tier drops (memories, lore) — 300 ≤ 300.
    const res = applyBudgetDrops(sections, 300, 450,);
    expect(res.totalTokens,).toBe(300,);
    expect(res.droppedTokens,).toBe(150,);
    expect(res.droppedSections,).toEqual(["memories", "lore",],);
  });

  test("under budget reports zero drops", () => {
    const sections = [section("system", 10,),];
    const res = applyBudgetDrops(sections, 100, 10,);
    expect(res,).toEqual({ totalTokens: 10, droppedTokens: 0, droppedSections: [], },);
  });
});

// Mutates `dropped` flags in place; returns the updated total.
describe("dropOverBudgetSections", () => {
  test("drops lossy tiers first, then lossless by rank, until under budget", () => {
    const sections = [
      section("system", 100,),
      section("lore", 50,),
      section("memories", 100,),
      section("postHistory", 80,),
      section("examples", 200,),
    ];

    // Total 530, budget 300: lossy tier exhausts first (memories 100 → lore
    // 50), then lossless by rank (examples 200) — 180 ≤ 300, postHistory kept.
    const remaining = dropOverBudgetSections(sections, 300, 530,);
    expect(remaining,).toBe(180,);
    expect(sections.map((s,) => s.dropped),).toEqual([false, true, true, false, true,],);
  });

  test("lossless sections survive while lossy tiers still have slack", () => {
    const sections = [
      section("memories", 60,),
      section("lore", 60,),
      section("postHistory", 80,),
    ];

    // Total 200, budget 100: both lossy sections drop (200→80) before any
    // lossless candidate — postHistory (lossless) is never touched.
    const remaining = dropOverBudgetSections(sections, 100, 200,);
    expect(remaining,).toBe(80,);
    expect(sections.map((s,) => s.dropped),).toEqual([true, true, false,],);
    expect(sections[2]?.dropped,).toBe(false,);
  });

  test("priority-0 sections are never dropped, even over budget", () => {
    const sections = [section("system", 500,),];
    const remaining = dropOverBudgetSections(sections, 10, 500,);
    expect(remaining,).toBe(500,);
    expect(sections[0]?.dropped,).toBe(false,);
  });

  test("unknown names are immune (undefined priority fails the > 0 gate)", () => {
    const sections = [section("mystery", 400,), section("lore", 50,),];
    const remaining = dropOverBudgetSections(sections, 100, 450,);
    expect(sections[0]?.dropped,).toBe(false,);
    expect(sections[1]?.dropped,).toBe(true,);
    expect(remaining,).toBe(400,);
  });

  test("pre-dropped sections are skipped", () => {
    const sections = [section("examples", 200, true,), section("lore", 50,),];
    const remaining = dropOverBudgetSections(sections, 100, 50,);
    expect(remaining,).toBe(50,);
    expect(sections.map((s,) => s.dropped),).toEqual([true, false,],);
  });

  test("under budget keeps everything", () => {
    const sections = [section("system", 10,), section("lore", 20,),];
    const remaining = dropOverBudgetSections(sections, 100, 30,);
    expect(remaining,).toBe(30,);
    expect(sections.map((s,) => s.dropped),).toEqual([false, false,],);
  });
});

describe("reorderPromptMessages", () => {
  test("dropped sections remove their message; systems move front in order", () => {
    const messages = [msg("user", "u1",), msg("system", "s1",), msg("system", "s2",),];
    const sections = [section("chatHistory", 10,), section("system", 10,), section("lore", 10,),];
    const out = reorderPromptMessages(messages, sections,);
    expect(out.map((m,) => m.content),).toEqual(["s1", "s2", "u1",],);
  });

  test("dropped tail message is removed", () => {
    const messages = [msg("system", "s",), msg("user", "gone",),];
    const sections = [section("system", 10,), section("examples", 10, true,),];
    const out = reorderPromptMessages(messages, sections,);
    expect(out.map((m,) => m.content),).toEqual(["s",],);
  });

  test("sections stay index-aligned with the reordered messages", () => {
    const messages = [msg("user", "u1",), msg("system", "s1",), msg("user", "u2",),];
    const sections = [section("chatHistory", 1,), section("system", 1,), section("postHistory", 1, true,),];
    reorderPromptMessages(messages, sections,);
    expect(sections.map((s,) => [s.name, s.dropped,]),).toEqual([
      ["system", false,],
      ["chatHistory", false,],
      ["postHistory", true,],
    ],);
  });
});

describe("reconcileSectionsAfterCompaction", () => {
  test("survivors keep refreshed rows, the summary gets its own row, folded rows are marked dropped", () => {
    const system = msg("system", "policy",);
    const old = msg("user", "old turn",);
    const recent = msg("user", "recent turn",);
    const sections = [section("system", 1,), section("chatHistory", 2,), section("chatHistory", 2,),];
    const summary = msg("system", "[Conversation Summary]\nold",);

    const report = reconcileSectionsAfterCompaction([system, old, recent,], sections, [system, summary, recent,],);

    expect(report.map((s,) => [s.name, s.dropped,]),).toEqual([
      ["system", false,],
      ["conversationSummary", false,],
      ["chatHistory", false,],
      ["chatHistory", true,],
    ],);
  });
});

describe("compactPromptHistory", () => {
  test("under budget reports no compaction and leaves messages alone", async () => {
    const messages = [msg("user", "hi",), msg("assistant", "hello",),];
    const result = await compactPromptHistory(messages, 10000,);
    expect(result.compacted,).toBe(false,);
    expect(result.summary,).toBeUndefined();
    expect(result.compactedTokens,).toBe(0,);
    expect(messages.length,).toBe(2,);
  });

  test("over budget replaces older messages with a system summary", async () => {
    // 30 short older messages so the capped extractive summary is genuinely
    // smaller than the window it replaces (operator: compaction must shrink).
    const original = Array.from({ length: 30, }, (_, i,) => msg("user", `m${i} ${"x".repeat(500,)}`,),);
    const messages = [...original,];
    const result = await compactPromptHistory(messages, 100,);
    expect(result.compacted,).toBe(true,);
    expect(result.summary,).toBeDefined();
    // Summary + last 10 kept.
    expect(messages.length,).toBe(11,);
    expect(messages[0]?.role,).toBe("system",);
    expect(messages[10]?.content,).toBe(original[29]?.content,);
    expect(result.summary,).toContain("m0",);
  });

  test("compactedTokens equals the total tokens removed from the list", async () => {
    const compactor = new ContextCompactor({ threshold: 0.85, keepLast: 10, },);
    const messages = Array.from({ length: 30, }, (_, i,) => msg("user", `m${i} ${"x".repeat(500,)}`,),);
    const before = compactor.totalTokens(messages,);
    const result = await compactPromptHistory(messages, 100,);
    const after = compactor.totalTokens(messages,);
    expect(result.compacted,).toBe(true,);
    // Net removal clamped at 0: the extractive summary can outweigh the
    // few (here: two) messages it replaces.
    expect(result.compactedTokens,).toBe(Math.max(0, before - after,),);
  });

  test("bails out when the compacted result would grow the prompt", async () => {
    // Two short older messages: the extractive summary (head+tail+ellipsis)
    // costs more than the segments it replaces, so compaction must refuse.
    const messages = Array.from({ length: 12, }, () => msg("user", "y".repeat(20,),),);
    const snapshot = [...messages,];
    const result = await compactPromptHistory(messages, 30,);
    expect(result.compacted,).toBe(false,);
    expect(result.compactedTokens,).toBe(0,);
    expect(result.summary,).toBeUndefined();
    expect(messages,).toEqual(snapshot,);
  });
});

describe("compactHarnessRecallPrefix", () => {
  test("returns empty string for an empty prefix", () => {
    expect(compactHarnessRecallPrefix("", 100,),).toBe("",);
  });

  test("passes through a prefix outside the recall wrapper", () => {
    expect(compactHarnessRecallPrefix("plain text", 100,),).toBe("plain text",);
  });

  test("keeps a fitting wrapped prefix byte-identical", () => {
    const prefix = "<prior-harness-runs>\n- run one\n</prior-harness-runs>";
    expect(compactHarnessRecallPrefix(prefix, 10_000,),).toBe(prefix,);
  });

  test("collapses older runs to a count line under a zero budget", () => {
    const prefix = "<prior-harness-runs>\n- run one\n- run two\n- run three\n</prior-harness-runs>";
    const capped = compactHarnessRecallPrefix(prefix, 0,);
    expect(capped.startsWith("<prior-harness-runs>",),).toBe(true,);
    expect(capped,).toContain("2 older runs omitted",);
  });
});

// PG-03: bulky per-turn/context sections must be droppable under the
// default PRIORITY table — an unregistered name would fail the `> 0` gate
// and stay immune, blowing the budget.
describe("dropOverBudgetSections — registry parity", () => {
  test("oversized contextFiles drops before chat history", () => {
    const sections = [section("system", 50,), section("contextFiles", 400,), section("lore", 50,),];
    const remaining = dropOverBudgetSections(sections, 100, 500,);
    expect(remaining,).toBeLessThanOrEqual(100,);
    expect(sections.find((sec,) => sec.name === "contextFiles")?.dropped,).toBe(true,);
  });

  test("oversized events drops before chat history", () => {
    const sections = [section("system", 50,), section("events", 400,), section("lore", 50,),];
    const remaining = dropOverBudgetSections(sections, 100, 500,);
    expect(remaining,).toBeLessThanOrEqual(100,);
    expect(sections.find((sec,) => sec.name === "events")?.dropped,).toBe(true,);
  });
});

// Operator decision A: turns are dropped whole, oldest first; the newest
// turn is NEVER partially cut — history may become empty.
describe("trimHistoryToBudget", () => {
  type Entry = { message: GenerationMessage; section: PromptSectionReport };

  function history(content: string, role: GenerationMessage["role"] = "user",): Entry {
    return {
      message: msg(role, content,),
      section: { name: "chatHistory", chars: content.length, tokens: estimateTokens(content,), dropped: false, },
    };
  }

  function lockstep(
    entries: Entry[],
    extra: PromptSectionReport[] = [],
  ): { messages: GenerationMessage[]; sections: PromptSectionReport[]; total: number } {
    const messages = [...extra.map(() => msg("system", "extra",)), ...entries.map((e,) => e.message),];
    const sections = [...extra, ...entries.map((e,) => e.section),];
    const total = sections.reduce((sum, s,) => sum + (s.dropped ? 0 : s.tokens), 0,);
    return { messages, sections, total, };
  }

  test("a generous budget leaves messages and sections byte-identical", () => {
    const { messages, sections, total, } = lockstep([history("hello",), history("hi there", "assistant",),], [
      section("system", 10,),
    ],);

    const before = structuredClone({ messages, sections, },);

    const res = trimHistoryToBudget(messages, sections, total, 10_000,);

    expect(res,).toEqual({ totalTokens: total, droppedTokens: 0, droppedSections: [], },);
    expect(messages,).toEqual(before.messages,);
    expect(sections,).toEqual(before.sections,);
  });

  test("drops whole oldest turns first, leaving newer turns untouched", () => {
    const b = history("b".repeat(400,),);
    const c = history("c".repeat(400,), "assistant",);
    const { messages, sections, total, } = lockstep([history("a".repeat(400,),), b, c,],);

    const res = trimHistoryToBudget(messages, sections, total, 250,);

    expect(sections[0]?.dropped,).toBe(true,);
    expect(sections[1]?.dropped,).toBe(false,);
    expect(sections[2]?.dropped,).toBe(false,);
    expect(messages[1]?.content,).toBe(b.message.content,);
    expect(messages[2]?.content,).toBe(c.message.content,);
    expect(res.totalTokens,).toBe(200,);
    expect(res.droppedSections,).toEqual(["chatHistory",],);
  });

  test("one droppedSections entry per dropped turn, including the newest", () => {
    const entries = [
      history("a".repeat(400,),),
      history("b".repeat(400,), "assistant",),
      history("c".repeat(400,),),
      history("d".repeat(400,), "assistant",),
    ];

    const { messages, sections, total, } = lockstep(entries,);

    const res = trimHistoryToBudget(messages, sections, total, 250,);

    // Budget 250 drops the two oldest 100-token turns whole (400 → 200).
    expect(res.droppedSections,).toEqual(["chatHistory", "chatHistory",],);
    expect(sections.filter((sec,) => sec.dropped).length,).toBe(2,);

    // The newest turn is dropped WHOLE when it alone exceeds the budget —
    // never partially cut (operator decision A).
    const single = lockstep([history(`NEWEST-${"n".repeat(1_996,)}`, "assistant",),],);
    const res2 = trimHistoryToBudget(single.messages, single.sections, single.total, 100,);
    expect(res2.droppedSections,).toEqual(["chatHistory",],);
  });

  test("newest turn too large for the budget → history empty, no partial content", () => {
    const newest = history(`NEWEST-${"n".repeat(1_996,)}`, "assistant",);
    const original = newest.message.content;
    const { messages, sections, total, } = lockstep([newest,],);

    const res = trimHistoryToBudget(messages, sections, total, 100,);

    expect(sections[0]?.dropped,).toBe(true,);
    expect(messages[0]?.content,).toBe(original,); // untouched, not truncated
    expect(res.droppedSections,).toEqual(["chatHistory",],);
    expect(res.droppedTokens,).toBe(total,);
    expect(res.totalTokens,).toBe(0,);
  });

  // Documents the over-budget residual: rank-0 non-history sections are
  // immune, so the invariant is max(budget, nonHistory), not budget.
  test("can exceed the budget when non-history alone does", () => {
    const system = section("system", 300,);
    const { messages, sections, total, } = lockstep([history("x".repeat(4_000,),),], [system,],);

    const res = trimHistoryToBudget(messages, sections, total, 100,);

    expect(res.totalTokens,).toBe(300,);
    expect(res.totalTokens,).toBeGreaterThan(100,);
    expect(sections[0],).toEqual(system,);
  });

  test("never resurrects an already-dropped section", () => {
    const dropped = history("a".repeat(400,),);
    dropped.section.dropped = true;
    const { messages, sections, total, } = lockstep([
      dropped,
      history("b".repeat(400,),),
      history("c".repeat(400,), "assistant",),
    ],);

    const res = trimHistoryToBudget(messages, sections, total, 50,);

    expect(sections[0]?.dropped,).toBe(true,);
    expect(messages[0]?.content,).toBe(dropped.message.content,);
    expect(sections[1]?.dropped,).toBe(true,);
    expect(sections[2]?.dropped,).toBe(true,);
    expect(messages[2]?.content,).toBe("c".repeat(400,),);
    expect(res.totalTokens,).toBe(0,);
    const emitted = sections.filter((s,) => !s.dropped).reduce((sum, s,) => sum + s.tokens, 0,);
    expect(res.totalTokens,).toBe(emitted,);
  });

  test("never touches non-chatHistory sections", () => {
    const system = section("system", 300,);
    const { messages, sections, total, } = lockstep([history("n".repeat(4_000,),),], [system,],);

    trimHistoryToBudget(messages, sections, total, 100,);

    expect(sections[0],).toEqual(system,);
    expect(sections[0]?.dropped,).toBe(false,);
  });

  // Rank-0 sections cannot be dropped, so when they alone exceed the budget
  // history is dropped whole and the excess remains — the precondition
  // `compression.overBudgetTokens` surfaces.
  test("non-history sections alone over budget drop history and leave the excess", () => {
    const nonHistory = section("system", 300,);
    const { messages, sections, total, } = lockstep([history("n".repeat(4_000,),),], [nonHistory,],);

    const res = trimHistoryToBudget(messages, sections, total, 100,);

    expect(res.totalTokens,).toBeGreaterThan(100,);
    expect(res.totalTokens,).toBe(300,);
    expect(sections[1]?.dropped,).toBe(true,);
    expect(messages[1]?.content,).toBe("n".repeat(4_000,),);
  });
});
