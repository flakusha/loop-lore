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
