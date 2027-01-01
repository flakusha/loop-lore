// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Task-signal mapping tests: the routing class of a dispatch and the exec
 * log's task-type vocabulary are different, and the mapping between them is
 * what the exec log reads back.
 */
import { describe, expect, it, } from "bun:test";
import {
  AUTO_GEN,
  BACKGROUND,
  estimateTokensForPrompt,
  INTERACTIVE_TURN,
  RERANKING,
  toHarnessTaskType,
  toTaskSignal,
  usesForSignal,
  usesForTaskType,
} from "./task-signal";

describe("toHarnessTaskType", () => {
  it("maps the chat turn to chat", () => {
    expect(toHarnessTaskType("interactive-turn",),).toBe("chat",);
  });

  it("maps the auto generation to auto-gen", () => {
    expect(toHarnessTaskType("auto-gen",),).toBe("auto-gen",);
  });

  it("maps an outbound ACP dispatch to its own bucket", () => {
    expect(toHarnessTaskType("harness",),).toBe("harness",);
  });

  it("maps the background transport to memory", () => {
    expect(toHarnessTaskType("background",),).toBe("memory",);
  });

  it("maps the dedicated rerank signal to memory", () => {
    expect(toHarnessTaskType("reranking",),).toBe("memory",);
  });

  it("rolls the AUX family up into aux", () => {
    expect(toHarnessTaskType("transition",),).toBe("aux",);
  });
});

describe("toTaskSignal", () => {
  it("classifies an AUX job as its own task class", () => {
    expect(toTaskSignal("transition",),).toEqual({ taskType: "transition", },);
  });

  it("keeps the named signals frozen", () => {
    expect(INTERACTIVE_TURN.taskType,).toBe("interactive-turn",);
    expect(AUTO_GEN.taskType,).toBe("auto-gen",);
    expect(BACKGROUND.taskType,).toBe("background",);
    expect(RERANKING.taskType,).toBe("reranking",);
  });
});

describe("usesForTaskType", () => {
  it("maps a harness dispatch to coding", () => {
    expect(usesForTaskType("harness",),).toEqual(["coding",],);
  });

  it("composes agentic-tool-use with the surface use when tools are required", () => {
    expect(usesForTaskType("harness", ["tools",],),).toEqual(["coding", "agentic-tool-use",],);
    expect(usesForTaskType("interactive-turn", ["tools",],),).toEqual(["chat", "agentic-tool-use",],);
  });

  it("maps an interactive turn without tools to chat", () => {
    expect(usesForTaskType("interactive-turn",),).toEqual(["chat",],);
  });

  it("maps every AUX job name to background-aux", () => {
    const auxNames = [
      "transition",
      "intent",
      "memory",
      "nsfw",
      "moderation",
      "gm-tool",
      "prompt-improve",
      "prompt-analysis",
      "injection-check",
      "message-action",
      "chat-title",
      "rag-ask",
      "carriage",
      "adapt",
      "immersion-audit",
      "image-prompt",
      "minimax-prompt",
      "battle-summary",
      "context-compaction",
      "growth-assist",
    ] as const;

    for (const task of auxNames) {
      expect(usesForTaskType(task,),).toEqual(["background-aux",],);
    }
  });

  it("keeps embeddings and rerank on the programming side", () => {
    expect(usesForTaskType("background",),).toEqual(["coding",],);
    expect(usesForTaskType("reranking",),).toEqual(["coding",],);
  });
});

describe("usesForSignal", () => {
  it("honors an explicit override over the default mapping", () => {
    expect(usesForSignal({ taskType: "auto-gen", uses: ["roleplay",], },),).toEqual(["roleplay",],);
  });

  it("falls back to the task-type mapping", () => {
    expect(usesForSignal(INTERACTIVE_TURN,),).toEqual(["chat",],);
  });
});

describe("estimateTokensForPrompt (script-aware)", () => {
  it("keeps pure-ASCII values identical to ceil(chars/4)", () => {
    expect(estimateTokensForPrompt([{ content: "12345678", },],),).toBe(2,);
    expect(estimateTokensForPrompt([{ content: "12345", },],),).toBe(2,);
    expect(estimateTokensForPrompt([{ content: "    ", },],),).toBe(1,);
  });

  it("counts CJK at ~1 token per codepoint, not chars/4", () => {
    // 6 CJK codepoints -> 6 tokens (old estimate: ceil(6/4) = 2)
    expect(estimateTokensForPrompt([{ content: "\u4e2d\u6587\u6d4b\u8bd5\u4e2d\u6587", },],),).toBe(6,);
  });

  it("blends mixed ASCII and CJK by class", () => {
    // "hello " = 6 ASCII quarters; 2 CJK = 8 quarters; ceil(14/4) = 4
    expect(estimateTokensForPrompt([{ content: "hello \u4e2d\u6587", },],),).toBe(4,);
  });

  it("counts an emoji surrogate pair once per codepoint", () => {
    // 2 x U+1F600 (UTF-16 length 4) -> 2 tokens, not 4 units / 4
    expect(estimateTokensForPrompt([{ content: "\ud83d\ude00\ud83d\ude00", },],),).toBe(2,);
  });

  it("weights Cyrillic between ASCII and CJK rates", () => {
    // 6 Cyrillic letters x 2 quarters = 12 -> 3 tokens
    // (ASCII would be 2, CJK would be 6)
    expect(estimateTokensForPrompt([{ content: "\u043f\u0440\u0438\u0432\u0435\u0442", },],),).toBe(3,);
  });

  it("returns 0 for empty input", () => {
    expect(estimateTokensForPrompt([{ content: "", },],),).toBe(0,);
    expect(estimateTokensForPrompt([],),).toBe(0,);
  });
});

describe("estimateTokensForPrompt (fixtures)", () => {
  // Exact quarter-token arithmetic per the implementation: ASCII weight 1,
  // dense scripts (Han/Kana/Hangul/emoji/fullwidth) weight 4, other multibyte
  // weight 2, result ceil(quarters/4).
  const fixtures: readonly { content: string; expected: number; name: string }[] = [
    { name: "ASCII-only", content: "Hello, world! 1234", expected: Math.ceil(18 / 4,), }, // 5
    { name: "CJK-only Han", content: "\u4e2d\u6587\u6d4b\u8bd5", expected: 4, },
    { name: "CJK-only Kana", content: "\u3053\u3093\u306b\u3061\u306f", expected: 5, },
    { name: "CJK-only Hangul", content: "\uc548\ub155\ud558\uc138\uc694", expected: 5, },
    { name: "mixed ASCII + CJK", content: "Hi \u4e16\u754c!", expected: Math.ceil((3 + 8 + 1) / 4,), }, // 3
    { name: "emoji-heavy", content: "\ud83d\ude00\ud83d\ude00\ud83d\ude00", expected: 3, },
    { name: "emoji + ASCII", content: "ok\ud83d\ude00", expected: Math.ceil((2 + 4) / 4,), }, // 2
    {
      name: "combining marks weight as other multibyte",
      // 10x "e" + U+0301: 10 ASCII quarters + 10 weight-2 quarters = 30 -> 8
      content: "e\u0301".repeat(10,),
      expected: 8,
    },
    { name: "Cyrillic-only", content: "\u043f\u0440\u0438\u0432\u0435\u0442", expected: 3, },
    { name: "fullwidth forms are dense", content: "\uff21\uff22\uff23", expected: 3, },
  ];

  for (const f of fixtures) {
    it(`estimates ${f.name} at ${f.expected} tokens`, () => {
      expect(estimateTokensForPrompt([{ content: f.content, },],),).toBe(f.expected,);
    });
  }

  it("splits a multi-message prompt across contents", () => {
    // 2 ASCII quarters + 8 dense quarters = 10 -> ceil(10/4) = 3
    expect(
      estimateTokensForPrompt([{ content: "ab", }, { content: "\u4e2d\u6587", },],),
    ).toBe(3,);
  });

  it("never lowers the estimate when text is added (monotonicity)", () => {
    const bases = ["", "hello world", "\u4e2d\u6587\u6d4b\u8bd5", "ok\ud83d\ude00", "e\u0301e\u0301",];
    const additions = ["a", "\u4e2d", "\ud83d\ude00", "\u0431", " longer suffix text \u4e2d\ud83d\ude00",];
    for (const base of bases) {
      for (const add of additions) {
        const before = estimateTokensForPrompt([{ content: base, },],);
        const after = estimateTokensForPrompt([{ content: base + add, },],);
        expect(after,).toBeGreaterThanOrEqual(before,);
      }
    }
  });

  it("estimates dense scripts at >= 1 token per codepoint", () => {
    const dense = "\u4e2d\u6587\u3053\u3093\uc548\ub155\ud83d\ude00\uff21";
    const codepoints = Array.from(dense,).length;
    expect(estimateTokensForPrompt([{ content: dense, },],),).toBeGreaterThanOrEqual(
      codepoints,
    );
  });

  it("keeps pure ASCII at ceil(chars/4) over large inputs", () => {
    const text = "abcdefgh".repeat(125,); // 1000 ASCII chars
    expect(estimateTokensForPrompt([{ content: text, },],),).toBe(250,);
    expect(estimateTokensForPrompt([{ content: text + "x", },],),).toBe(251,);
    expect(estimateTokensForPrompt([{ content: text + "xy", },],),).toBe(251,);
  });
});
