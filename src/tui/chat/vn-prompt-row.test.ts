// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * VnPromptRow: option-number resolution, reset staleness and the no-chat
 * refresh guard. The network paths are covered by vn-prompts.test.ts.
 */
import { describe, expect, it, } from "bun:test";
import type { ChatMessage, } from "./types";
import { type VnPromptHost, VnPromptRow, } from "./vn-prompt-row";
import type { VnPrompt, } from "./vn-prompts";

const PROMPT: VnPrompt = {
  id: "p1",
  kind: "choice",
  text: "Pick one",
  options: [
    { id: "o1", text: "Left", },
    { id: "o2", text: "Right", },
  ],
};

function makeHost(overrides: Partial<VnPromptHost> = {},): VnPromptHost {
  return {
    chatId: null,
    sessionToken: undefined,
    vnSceneIndex: 0,
    transcriptLines: [],
    typingRow: null,
    streamRow: null,
    scrollToBottom() {},
    showError() {},
    addMessage(_message: ChatMessage,) {},
    ...overrides,
  };
}

describe("VnPromptRow", () => {
  it("resolves a bare option number to its prompt and option", () => {
    const row = new VnPromptRow();
    row.prompts = [PROMPT,];
    expect(row.resolve("2",),).toEqual({ number: 2, prompt: PROMPT, option: PROMPT.options[1]!, },);
    expect(row.resolve("0",),).toBeUndefined();
    expect(row.resolve("3",),).toBeUndefined();
    expect(row.resolve("x",),).toBeUndefined();
  });

  it("reset drops the cards so their numbers stop resolving", () => {
    const row = new VnPromptRow();
    row.prompts = [PROMPT,];
    row.reset();
    expect(row.prompts,).toEqual([],);
    expect(row.resolve("1",),).toBeUndefined();
  });

  it("refresh without a chat makes no request and keeps the block empty", async () => {
    const row = new VnPromptRow();
    await row.refresh(makeHost(),);
    expect(row.prompts,).toEqual([],);
  });
});
