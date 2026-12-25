// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI dispatch for command actions: the media commands (/sfx, /music, /voice,
 * /video) answer POST /messages with an action payload instead of a chat
 * message, so the TUI performs the generation call itself and reloads the
 * transcript once the asset is linked.
 */
import { resolveApiBase, } from "../../utils/api-base";
import { API_BASE, fetchJson, loadMessages, } from "./api";
import type { ChatHost, } from "./types";

/** One command action returned alongside a command response. */
export interface CommandAction {
  command?: string | null;
  action?: string | null;
  actionPayload?: Record<string, unknown> | null;
  systemMessage?: string | null;
}

/** Action → generation endpoint and human label. */
const ACTION_TARGETS: Record<string, { endpoint: string; label: string }> = {
  "generate-sfx": { endpoint: "/api/v1/generation/audio", label: "Sound effect", },
  "generate-music": { endpoint: "/api/v1/generation/audio", label: "Music", },
  "generate-voice": { endpoint: "/api/v1/generation/audio", label: "Voice", },
  "generate-video": { endpoint: "/api/v1/generation/video", label: "Video", },
};

/** Payload fields forwarded verbatim to the generation route. */
const PASS_THROUGH = [
  "prompt",
  "text",
  "seconds",
  "seed",
  "provider",
  "workflow",
  "messageId",
  "negative_prompt",
  "width",
  "height",
  "frames",
] as const;

/**
 * Build the generation request body for one action.
 * @param action - the command action name
 * @param payload - the action payload from the command response
 * @param chatId - chat the generated asset is linked to
 * @returns the route body
 */
function actionBody(
  action: string,
  payload: Record<string, unknown>,
  chatId: string,
): Record<string, unknown> {
  const body: Record<string, unknown> = { chatId, };
  for (const key of PASS_THROUGH) {
    if (payload[key] !== undefined) { body[key] = payload[key]; }
  }

  if (typeof body.prompt !== "string" && typeof body.text === "string") { body.prompt = body.text; }
  delete body.text;
  // A voice action is always TTS: the route then prefers a TTS provider.
  if (action === "generate-voice") { body.subtype = "tts"; }
  return body;
}

/**
 * Perform the generation call behind a command action.
 * @param host - chat host providing token, chat id and transcript sink
 * @param action - the action returned by the command response
 */
export async function dispatchCommandAction(host: ChatHost, action: CommandAction,): Promise<void> {
  const name = action.action ?? undefined;
  const target = name ? ACTION_TARGETS[name] : undefined;
  const chatId = host.chatId;
  if (!name || !target || !chatId) { return; }

  const result = await fetchJson<{ data?: { id?: string; jobId?: string } }>(
    `${resolveApiBase(API_BASE,)}${target.endpoint}`,
    {
      method: "POST",
      auth: host.sessionToken ? { sessionToken: host.sessionToken, } : undefined,
      body: actionBody(name, action.actionPayload ?? {}, chatId,),
      handle401: false,
      timeout: host.sendTimeoutMs,
    },
  );

  if (!result.ok) {
    host.showError(`${target.label} generation failed: ${result.error.message}`,);
    return;
  }

  const jobId = result.data.data?.jobId;
  if (jobId) {
    // The async video route queues a job; status polling lives in the web UI.
    host.addMessage({
      id: crypto.randomUUID(),
      role: "system",
      content: `${target.label} job ${jobId} queued; follow it in the web UI.`,
    },);

    return;
  }

  await loadMessages(host,);
}

/**
 * Handle a command response from POST /messages.
 * @param host - chat host
 * @param action - the command response envelope
 * @returns true when the response was a command (no chat row to render)
 */
export async function handleCommandResponse(host: ChatHost, action: CommandAction,): Promise<boolean> {
  if (!action.command) { return false; }
  if (action.systemMessage) {
    host.addMessage({ id: crypto.randomUUID(), role: "system", content: action.systemMessage, },);
  }

  await dispatchCommandAction(host, action,);
  return true;
}
