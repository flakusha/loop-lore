// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 250
/**
 * TUI regen/continue/retry/variant commands.
 *
 * Stateless mirrors of the web UI's generation controls:
 *   /regen [messageId] [style] — POST /api/v1/generation/regenerate
 *   /continue [actorId]        — POST /api/v1/generation/continue
 *   /retry                     — re-sends the last user message through the
 *                                ordinary send path (send.ts handleSend)
 *   /variant prev|next         — GET /messages/:id/variants + PATCH /variant
 *
 * Confirmless and non-destructive: regenerate/continue create new content
 * server-side, variant switching only re-points the persisted selection, and
 * retry replays the caller's own text. All commands ride the same HTTP client
 * seam (`setFetch`) as the other TUI command modules so tests stub it.
 */
import { safeFetch as _realFetch, } from "../../utils";
import { API_BASE, loadMessages, } from "./api";
import { handleSend, } from "./send";
import type { ChatHost, ChatMessage, } from "./types";

/** Client-only commands this module adds to the completion/help strip. */
export const REGEN_COMMANDS = [
  { name: "regen", descriptionKey: "commands.regen", },
  { name: "continue", descriptionKey: "commands.continue", },
  { name: "retry", descriptionKey: "commands.retry", },
  { name: "variant", descriptionKey: "commands.variant", },
] as const;

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) — mirrors `chat/api.ts setFetch`. */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** Reset session variant cursor state (tests only). */
export function resetVariantCursor(): void {
  variantCursor.clear();
}

/** Result of one regen-module API call. */
type RegenResult<T,> = { ok: true; data: T } | { ok: false; error: string };

/** One variant sibling from GET /messages/:id/variants (raw row + content). */
export interface VariantRow {
  id: string;
  content: string;
  swipe_index: number | null;
}

/**
 * Parsed `/regen|/continue|/retry|/variant` invocation.
 * @param name - command without the slash
 * @param args - remaining whitespace-split arguments
 */
export interface RegenCommandArgs {
  name: string;
  args: string[];
}

/**
 * Split a TUI input line into this module's command name and arguments.
 * @param text - raw input starting with `/`
 * @returns the parsed command, or null when the text is not one of these
 */
export function parseRegenCommand(text: string,): RegenCommandArgs | null {
  const parts = text.trim().split(/\s+/,);
  const name = parts[0]?.slice(1,);
  if (
    name !== "regen" && name !== "continue" && name !== "retry" &&
    name !== "variant"
  ) {
    return null;
  }

  return { name, args: parts.slice(1,), };
}

/** Session-only variant cursor per message id (web parity: reset on reload). */
const variantCursor = new Map<string, number>();

/**
 * The transcript message a regen-family command targets: the selected
 * transcript row when one is picked, else the newest assistant message.
 * @param host - chat host
 * @returns the target message id, or null when the transcript is empty
 */
export function targetMessageId(host: ChatHost,): string | null {
  if (host.selectedMessageId) { return host.selectedMessageId; }
  for (let i = host.messages.length - 1; i >= 0; i--) {
    if (host.messages[i]?.role === "assistant") { return host.messages[i]?.id ?? null; }
  }

  return host.messages.length > 0 ? host.messages[host.messages.length - 1]?.id ?? null : null;
}

/**
 * The text `/retry` replays: the newest user message's content.
 * @param messages - transcript messages, oldest first
 * @returns the content, or null when no user message exists
 */
export function pickRetryText(messages: readonly ChatMessage[],): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role === "user" && m.content.trim().length > 0) { return m.content; }
  }

  return null;
}

/**
 * Compute the next variant index for a direction, wrapping at the ends. The
 * cursor starts at 0 (the parent row) and is remembered per message for the
 * session, mirroring the web UI's session-only `variantIndex` field.
 * @param messageId - parent message id (cursor carrier)
 * @param count - number of visible variants
 * @param direction - -1 for prev, +1 for next
 * @returns the index to select, or null when there is nothing to switch to
 */
export function nextVariantIndex(
  messageId: string,
  count: number,
  direction: number,
): number | null {
  if (count <= 1) { return null; }
  const current = variantCursor.get(messageId,) ?? 0;
  const next = (current + direction + count) % count;
  variantCursor.set(messageId, next,);
  return next;
}

/** One authenticated JSON call against the chat API. */
async function call<T,>(
  path: string,
  sessionToken: string | undefined,
  init: { method?: string; body?: Record<string, unknown> } = {},
): Promise<RegenResult<T>> {
  try {
    const result = await _fetch<T>(`${API_BASE}${path}`, {
      method: init.method ?? "GET",
      auth: sessionToken ? { sessionToken, } : undefined,
      body: init.body,
      handle401: false,
    },);

    if (!result.ok) {
      return {
        ok: false,
        error: result.status !== undefined ? `HTTP ${result.status}` : result.error.message,
      };
    }

    return { ok: true, data: result.data, };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/** Report a failure as a transcript system line (confirmless, no toast). */
function fail(host: ChatHost, what: string, error: string,): void {
  host.addMessage({
    id: crypto.randomUUID(),
    role: "system",
    content: `${what} failed: ${error}`,
  },);
}

/** Add an informational system line to the transcript. */
function note(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/**
 * `/regen [messageId] [style]` — regenerate the target assistant message as a
 * new sibling variant via POST /api/v1/generation/regenerate.
 * @param host - chat host
 * @param args - optional message id, optional regen style
 */
async function dispatchRegen(host: ChatHost, args: string[],): Promise<void> {
  if (!host.chatId) {
    host.showError("No active chat.",);
    return;
  }

  const messageId = args[0] ?? targetMessageId(host,);
  if (!messageId) {
    host.showError("No message to regenerate. Select one or pass a message id.",);
    return;
  }

  const body: Record<string, unknown> = { chatId: host.chatId, messageId, };
  if (args[1] !== undefined) { body.style = args[1]; }

  const result = await call<{ ready?: boolean; cancelled?: boolean }>(
    "/api/v1/generation/regenerate",
    host.sessionToken,
    { method: "POST", body, },
  );

  if (!result.ok) {
    fail(host, "Regen", result.error,);
    return;
  }

  const state = result.data.cancelled
    ? "cancelled the in-flight generation"
    : result.data.ready
    ? "queued a fresh variant"
    : "requested a fresh variant";

  note(host, `Regen: ${state} for ${messageId}.`,);
  await loadMessages(host,);
}

/**
 * `/continue [actorId]` — continue a partial/cancelled assistant message via
 * POST /api/v1/generation/continue. The actor defaults to the chat's first
 * participant; pass an explicit id for group chats.
 * @param host - chat host
 * @param args - optional actor id
 */
async function dispatchContinue(host: ChatHost, args: string[],): Promise<void> {
  if (!host.chatId) {
    host.showError("No active chat.",);
    return;
  }

  const messageId = targetMessageId(host,);
  if (!messageId) {
    host.showError("No message to continue.",);
    return;
  }

  let actorId = args[0];
  if (actorId === undefined) {
    const participants = await call<
      Array<{ actor_id: string }>
    >(`/api/v1/chats/${encodeURIComponent(host.chatId,)}/participants`, host.sessionToken,);

    if (!participants.ok) {
      fail(host, "Continue", participants.error,);
      return;
    }

    actorId = participants.data[0]?.actor_id;
    if (!actorId) {
      host.showError("No participant actor found; pass one: /continue <actorId>.",);
      return;
    }
  }

  const result = await call<{ ok?: boolean; error?: string }>(
    "/api/v1/generation/continue",
    host.sessionToken,
    {
      method: "POST",
      body: { chatId: host.chatId, messageId, actorId, },
    },
  );

  if (!result.ok || result.data.ok === false) {
    fail(host, "Continue", result.ok ? result.data.error ?? "rejected" : result.error,);
    return;
  }

  note(host, `Continue: extending ${messageId} (actor ${actorId}).`,);
  await loadMessages(host,);
}

/**
 * `/variant prev|next` — switch the target message's persisted variant.
 * @param host - chat host
 * @param args - one of `prev` / `next`
 */
async function dispatchVariant(host: ChatHost, args: string[],): Promise<void> {
  const direction = args[0] === "prev" ? -1 : args[0] === "next" ? 1 : 0;
  if (direction === 0) {
    host.showError("Usage: /variant prev|next",);
    return;
  }

  const messageId = targetMessageId(host,);
  if (!messageId) {
    host.showError("No message selected.",);
    return;
  }

  const variants = await call<VariantRow[]>(
    `/api/v1/messages/${encodeURIComponent(messageId,)}/variants`,
    host.sessionToken,
  );

  if (!variants.ok) {
    fail(host, "Variant", variants.error,);
    return;
  }

  const index = nextVariantIndex(messageId, variants.data.length, direction,);
  if (index === null) {
    note(host, `Variant: no alternatives for ${messageId}.`,);
    return;
  }

  const selected = await call<VariantRow>(
    `/api/v1/messages/${encodeURIComponent(messageId,)}/variant`,
    host.sessionToken,
    { method: "PATCH", body: { variantIndex: index, }, },
  );

  if (!selected.ok) {
    fail(host, "Variant", selected.error,);
    return;
  }

  note(host, `Variant: switched to ${index + 1}/${variants.data.length}.`,);
  await loadMessages(host,);
}

/**
 * `/retry` — replay the newest user message through the ordinary send path.
 * Confirmless and replay-safe: handleSend carries its own idempotency key
 * and in-flight guard.
 * @param host - chat host
 */
async function dispatchRetry(host: ChatHost,): Promise<void> {
  const text = pickRetryText(host.messages,);
  if (text === null) {
    host.showError("No user message to retry.",);
    return;
  }

  await handleSend(host, text,);
}

/**
 * Dispatch a regen-family slash command.
 * @param host - chat widget host
 * @param text - trimmed input starting with `/`
 * @returns whether the text was a handled command
 */
export async function dispatchRegenCommand(host: ChatHost, text: string,): Promise<boolean> {
  const parsed = parseRegenCommand(text,);
  if (!parsed) { return false; }
  switch (parsed.name) {
    case "regen":
      await dispatchRegen(host, parsed.args,);
      return true;
    case "continue":
      await dispatchContinue(host, parsed.args,);
      return true;
    case "retry":
      await dispatchRetry(host,);
      return true;
    case "variant":
      await dispatchVariant(host, parsed.args,);
      return true;
    default:
      return false;
  }
}
