// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /voice [text] — narrate text with the configured TTS provider.
 *
 * Defaults to the last assistant message in the chat. Returns a command
 * action; the web frontend posts it to POST /api/v1/generation/audio with
 * `subtype: "tts"`, and the persisted track is played by the chat audio
 * player like any other audio asset.
 */

import { type CommandContext, type CommandResult, registerCommand, } from "./registry";

/** Longest narration accepted here; the audio route caps prompts at 2000. */
const MAX_VOICE_CHARS = 2_000;

/**
 * Newest assistant message in the transcript, when there is one.
 * @param ctx - command context carrying the chat messages
 * @returns the message id and content
 */
function lastAssistantMessage(ctx: CommandContext,): { id: string; content: string } | undefined {
  const messages = ctx.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "assistant") {
      return { id: message.id, content: message.content, };
    }
  }

  return undefined;
}

/**
 * Handler for voice narration.
 * @param args - optional text to narrate
 * @param ctx - command context (defaults to the last assistant message)
 * @returns the action payload or a usage hint
 */
function handleVoice(args: string[], ctx: CommandContext,): CommandResult {
  const explicit = args.join(" ",).trim();
  const last = explicit ? undefined : lastAssistantMessage(ctx,);
  const text = (explicit || last?.content || "").trim();

  if (!text) {
    return {
      systemMessage: "Usage: /voice [text] — narrate text (default: the last assistant message).",
      handled: true,
    };
  }

  if (text.length > MAX_VOICE_CHARS) {
    return {
      systemMessage: `Text is ${text.length} characters; /voice accepts at most ${MAX_VOICE_CHARS}.`,
      handled: true,
    };
  }

  return {
    action: "generate-voice",
    actionPayload: { text, subtype: "tts", ...(last ? { messageId: last.id, } : {}), },
    handled: true,
  };
}

registerCommand("voice", handleVoice, { capabilities: ["network", "write-asset",], },);
