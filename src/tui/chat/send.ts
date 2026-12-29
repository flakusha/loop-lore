// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The TUI send lifecycle: POST one message, follow its generation stream and
 * settle the transcript. Split from api.ts (the generic client surface) so
 * each file keeps one concern.
 */
import { isLocale, } from "../../i18n/locale-registry";
import { asError, jsonParseOr, safeJsonStringify, } from "../../utils";
import { resolveApiBase, } from "../../utils/api-base";
import { AGE_GATE_CONSENT_LINE, getAgeGateStatus, resetAgeGateCache, } from "./age-consent";
import { API_BASE, failureReason, fetchJson, loadMessages, } from "./api";
import type { MessageAttachment, } from "./api";
import { parseBattleActionPayload, } from "./battle-types";
import { type CommandAction, handleCommandResponse, } from "./command-actions";
import { openSendStream, } from "./stream";
import type { ChatHost, } from "./types";

/**
 * The operator TUI locale (LOOP_LORE_LOCALE, resolved as `src/tui/i18n.ts`
 * does) as an `Accept-Language` value, so the server localizes command
 * replies in the language the shell renders. Undefined when unset or
 * invalid: the server already defaults to en, so no header is sent.
 */
function acceptLanguage(): string | undefined {
  const raw = process.env.LOOP_LORE_LOCALE?.trim().toLowerCase();
  return raw && isLocale(raw,) ? raw : undefined;
}

/** Envelope fields a failure body can carry (also read by `failureReason`). */
type FailureEnvelope = Parameters<typeof failureReason>[0];

/** Surface a stable reason from a captured failure body. Typed VN 409s win. */
function sendFailureMessage(error: Error, status?: number,): string {
  const failure = error as Error & { body?: unknown };
  const body = failure.body;
  let envelope: FailureEnvelope | undefined;
  if (typeof body === "string") {
    envelope = jsonParseOr<FailureEnvelope>(body, {},);
  } else if (body && typeof body === "object") {
    envelope = body as FailureEnvelope;
  }

  const typed = envelope?.data?.reason;
  if (status === 409 && (typed === "pending_choice" || typed === "pending_question")) {
    return typed === "pending_choice" ? "VN choice pending" : "VN question pending";
  }

  const reason = envelope ? failureReason(envelope,) : undefined;
  if (!reason && typeof body === "string" && body.startsWith("NSFW access denied: ",)) {
    return error.message + ": " + body.slice(20,);
  }

  return reason ? error.message + ": " + reason : error.message;
}

/**
 * Remember a terminal battle payload so the reloaded summary message renders
 * as one grouped card.
 * @param host - chat host that owns the battle store
 * @param envelope - command response
 * @returns true when a terminal battle was remembered
 */
function rememberTerminalBattle(host: ChatHost, envelope: CommandAction,): boolean {
  const battle = parseBattleActionPayload(envelope.actionPayload,);
  if (!battle?.summary?.over) { return false; }
  host.rememberBattlePayload?.(battle, envelope.systemMessage ?? "",);
  return true;
}

/**
 * Send message via POST /api/chats/:id/messages.
 * Shows typing indicator, adds user message + assistant auto-reply.
 * @param host
 * @param text
 * @param attachments - optional asset ids the sent message carries
 * @returns {Promise<void>}
 */
export async function handleSend(
  host: ChatHost,
  text: string,
  attachments?: MessageAttachment[],
): Promise<void> {
  if (!host.chatId) {
    host.showError("No active chat. Press F1 to pick one, or create a chat first.",);
    return;
  }

  if (host.isSending) { return; }

  // Claim in-flight before the age-gate await so a second Enter while status
  // is being fetched cannot open a concurrent send.
  host.isSending = true;

  // F1 can switch chats mid-generation; pin every write below to this chat.
  const chatId = host.chatId;

  // Per-user global gate: surface the consent line before opening a stream or
  // POSTing. The server's enforceAgeGate stays authoritative; failures fail open.
  const ageGate = await getAgeGateStatus(host.sessionToken,);
  if (ageGate?.isEnabled && !ageGate.hasPassed) {
    host.showError(AGE_GATE_CONSENT_LINE,);
    host.isSending = false;
    host.requestRender();
    return;
  }

  host.showTyping(true,);

  // The POST blocks until generation finishes, so subscribe first: the server
  // replays its buffer plus live tokens over this same channel.
  const stream = openSendStream(host,);
  const postAbort = new AbortController();
  let cancelled = false;
  host.setActiveSend?.({
    chatId,
    abort: (): void => {
      cancelled = true;
      stream.close();
      postAbort.abort();
    },
  },);

  try {
    const idempotencyKey = crypto.randomUUID();
    const payload = attachments?.length
      ? { content: text, role: "user", attachments, idempotencyKey, }
      : { content: text, role: "user", idempotencyKey, };

    const locale = acceptLanguage();
    const bodyResult = safeJsonStringify(payload,);
    const result = await fetchJson<{
      id?: string;
      assistantMessage?: { id: string; content: string };
      command?: string | null;
      systemMessage?: string | null;
      action?: string | null;
      actionPayload?: Record<string, unknown> | null;
    }>(`${resolveApiBase(API_BASE,)}/api/v1/chats/${encodeURIComponent(chatId,)}/messages`, {
      method: "POST",
      auth: host.sessionToken ? { sessionToken: host.sessionToken, } : undefined,
      headers: {
        "Idempotency-Key": idempotencyKey,
        ...(locale ? { "Accept-Language": locale, } : {}),
      },
      body: bodyResult.ok ? bodyResult.value : "{}",
      handle401: false,
      // Consent/age 403s carry a stable reason in the body; safeFetch only
      // attaches it to the error when the caller opts in.
      includeErrorBody: true,
      // This POST blocks on a whole assistant generation server-side, so the
      // shared 30s safeFetch default would abort turns the server completes.
      timeout: host.sendTimeoutMs,
      signal: postAbort.signal,
    },);

    stream.close();
    // The POST blocks on a full generation; a switch during that await must
    // not append this turn's rows to the newly selected chat or reload it.
    if (host.chatId !== chatId) { return; }
    host.hideTyping();
    host.setStreamContent?.(null,);
    if (cancelled) { return; }

    if (!result.ok) {
      // A consent 403 means the cached status is stale; re-check next send.
      if (result.status === 403) { resetAgeGateCache(); }
      host.showError(sendFailureMessage(result.error, result.status,),);
      return;
    }

    const data = result.data;

    // Command responses carry no chat row: the TUI runs the action itself.
    // A terminal battle remembers its payload first so the reloaded summary
    // message renders as the grouped card instead of plain text.
    const rememberedBattle = rememberTerminalBattle(host, data,);
    const handled = await handleCommandResponse(host, data,);
    // Reload once the payload is stored so the persisted summary message is
    // the single representation the card attaches to.
    if (rememberedBattle) { await loadMessages(host,); }
    if (handled) { return; }

    if (!data.id) { return; }

    // Add user message
    host.addMessage({ id: data.id, role: "user", content: text, },);

    // Add assistant auto-reply if present. Live tokens already arrived over
    // SSE; without one, the transcript reload below is the polling fallback.
    if (data.assistantMessage) {
      host.addMessage({
        id: data.assistantMessage.id,
        role: "assistant",
        content: data.assistantMessage.content,
      },);
    } else {
      await loadMessages(host,);
    }
  } catch (error) {
    stream.close();
    host.setStreamContent?.(null,);
    host.hideTyping();
    if (cancelled) { return; }
    if (host.chatId === chatId) {
      host.showError(`Network error: ${asError(error,).message}`,);
    }
  } finally {
    host.setActiveSend?.(null,);
    host.isSending = false;
    host.requestRender();
  }
}
