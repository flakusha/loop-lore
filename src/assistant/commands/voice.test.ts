// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** /voice command tests — explicit text, last-assistant default, and limits. */

import { describe, expect, it, } from "bun:test";
import "./voice";
import { type CommandContext, type CommandResult, getCommand, } from "./registry";

function voiceHandler(): (args: string[], ctx: CommandContext,) => CommandResult | Promise<CommandResult> {
  const handler = getCommand("voice",);
  if (!handler) { throw new Error("/voice not registered",); }
  return handler;
}

function context(overrides?: Partial<CommandContext>,): CommandContext {
  return { chatId: "chat-1", ...overrides, };
}

describe("/voice", () => {
  it("reports usage when there is no text and no assistant message", async () => {
    const result = await voiceHandler()([], context(),);
    expect(result.handled,).toBe(true,);
    expect(result.action,).toBeUndefined();
    expect(result.systemMessageKey,).toEqual({ key: "assistant.voice.usage", },);
    expect(result.systemMessage,).toContain("Usage: /voice [text]",);
  });

  it("narrates explicit text without a message id", async () => {
    const result = await voiceHandler()(
      ["Hello", "there",],
      context({
        messages: [
          { id: "m-1", role: "assistant", content: "ignored", created_at: "2026-01-01T00:00:00Z", },
        ],
      },),
    );

    expect(result.action,).toBe("generate-voice",);
    expect(result.actionPayload,).toEqual({ text: "Hello there", subtype: "tts", },);
    expect(result.handled,).toBe(true,);
  });

  it("defaults to the newest assistant message with its id", async () => {
    const result = await voiceHandler()(
      [],
      context({
        messages: [
          { id: "m-1", role: "assistant", content: "First", created_at: "2026-01-01T00:00:00Z", },
          { id: "m-2", role: "assistant", content: "  Latest line  ", created_at: "2026-01-01T00:01:00Z", },
          { id: "m-3", role: "user", content: "Next", created_at: "2026-01-01T00:02:00Z", },
        ],
      },),
    );

    expect(result.actionPayload,).toEqual({
      text: "Latest line",
      subtype: "tts",
      messageId: "m-2",
    },);
  });

  it("rejects text over the narration limit", async () => {
    const result = await voiceHandler()(["x".repeat(2001,),], context(),);
    expect(result.action,).toBeUndefined();
    expect(result.systemMessageKey,).toEqual({
      key: "assistant.voice.tooLong",
      params: { length: 2001, max: 2000, },
    },);

    expect(result.systemMessage,).toContain("2001",);
  });
});
