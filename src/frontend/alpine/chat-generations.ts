// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 545
import type {
  ChatState,
} from "./types";

import {
  ErrorEvent,
} from "../../validation/schemas/responses";

import {
  SANITIZE_CONFIG,
} from "./chat-utils/sanitize";

import {
  apiFetch,
} from "./htmx";

import {
  jsonBody,
  jsonParseOr,
} from "./json";

import {
  log as rootLog,
} from "./logger";

import {
  parseOr,
} from "./validation";

import {
  t,
} from "./i18n";

import { safeResponseJson, } from "../../utils";
import {
  trackTelemetry,
} from "./telemetry";

import { chatGenerationPolling, harnessPayload, } from "./chat-generation-polling";
import { wireHarnessStreamFrames, } from "./chat-harness-stream-frames";

import { addTableCardLabels, } from "./chat-utils/table-cards";

import { escapeHtml, } from "../html-escape";

const log = rootLog.child({ module: "chat", },);
const getDOMPurify = () => globalThis.__DOMPurify as { sanitize(html: string, config?: unknown,): string } | undefined;

// Bounded reconnect for a hard-closed EventSource: 500ms, 1s, 2s, 4s, 5s cap.
const SSE_RECONNECT_BASE_MS = 500;
const SSE_RECONNECT_MAX_MS = 5000;
const SSE_MAX_RECONNECT_ATTEMPTS = 5;
const sseReconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
let nextSseConnectToken = 0;
const sseConnectTokens = new Map<string, number>();
// Live generation stream per chat, so cancelling one chat never closes
// another chat stream.
const generationStreams = new Map<string, EventSource>();
// Chat that opened each stream; the shared `_generationEventSource` is only a
// display handle.
const generationStreamOwners = new WeakMap<EventSource, string>();

// Harness-cancel seam (TASK-harness-turn-cancel): Lane A route
// `POST /api/v1/harness/turns/:turnId/cancel`, body
// `{chatId?, turnId?, reason?, source?, detail?}`, response
// `{ok, turnId, state, message?}` (200 cancelled/already-finished,
// 404 not-found, 403 forbidden, 409 not-cancellable).
const harnessTurnCancelUrl = (turnId: string,) => `/api/v1/harness/turns/${encodeURIComponent(turnId,)}/cancel`;

/** In-flight harness turn id per chat, learned from `harness-turn-started` frames. */
const activeHarnessTurnIds = new Map<string, string>();

// POST /api/v1/generation/cancel payload: the success envelope from
// generation-routes/cancel.ts `{ok: true, chatId, reason, source, detail}` or
// the shared jsonError envelope `{error, code, meta}` (no `ok` field).
type GenerationCancelPayload =
  | { ok: true; chatId: string; reason: string; source: string; detail: string }
  | { ok?: false; error?: string };

function isGenerationCancelPayload(value: unknown,): value is GenerationCancelPayload {
  if (typeof value !== "object" || value === null) { return false; }
  const v = value as Record<string, unknown>;
  if ("ok" in v) { return v.ok === true; }
  return typeof v.error === "string";
}

/** Session-scoped replay cursor key for a chat's generation stream. */
const sseSeqKey = (chatId: string,) => `loop-lore:gen:chat:${chatId}:lastSeq`;

/** Read the persisted SSE replay cursor for a chat (null when absent/invalid). */
function readSseLastSeq(chatId: string,): number | null {
  try {
    const raw = globalThis.sessionStorage?.getItem(sseSeqKey(chatId,),);
    if (raw === null || raw === undefined) { return null; }
    const parsed = Number(raw,);
    return Number.isFinite(parsed,) ? parsed : null;
  } catch {
    return null;
  }
}

/** Persist the SSE replay cursor for a chat. */
function writeSseLastSeq(chatId: string, seq: number,): void {
  try {
    globalThis.sessionStorage?.setItem(sseSeqKey(chatId,), String(seq,),);
  } catch {
    /* storage unavailable or full — cursor stays in-memory */
  }
}

/** Drop the persisted SSE replay cursor for a chat. */
function clearSseLastSeq(chatId: string,): void {
  try {
    globalThis.sessionStorage?.removeItem(sseSeqKey(chatId,),);
  } catch {
    /* storage unavailable */
  }
}

/** Cancel a pending generation-stream reconnect for a chat. */
function cancelSseReconnect(chatId: string,): void {
  const timer = sseReconnectTimers.get(chatId,);
  if (timer !== undefined) {
    clearTimeout(timer,);
    sseReconnectTimers.delete(chatId,);
  }
}

export const chatGenerations: Partial<ChatState> & ThisType<ChatState> = {
  /**
   * @param {string} chatId
   * @returns {void}
   */
  connectGenerationSSE(chatId: string,) {
    cancelSseReconnect(chatId,);
    const priorStream = generationStreams.get(chatId,);
    if (priorStream) { priorStream.close(); }

    this.isGenerating = true;

    const url = `/api/v1/generation/stream/${chatId}`;
    const self = this;

    // Stale-stream guard: handlers close over the chat this stream belongs to
    // and must not write shared stream state after the user switched chats.
    const isStale = () => self.activeChat !== chatId;
    const connectToken = ++nextSseConnectToken;
    sseConnectTokens.set(chatId, connectToken,);
    const isSuperseded = () => isStale() || sseConnectTokens.get(chatId,) !== connectToken;

    let reconnectAttempt = 0;
    // Last SSE `id:` seen for this chat; replayed frames at or below it are
    // duplicates after a manual reconnect. Seeded from sessionStorage so the
    // cursor survives reloads and tab restores.
    let lastEventId: number | null = readSseLastSeq(chatId,);

    const reloadAfterDone = (): void => {
      void (async () => {
        try {
          await self.loadMessages();
          await self.fireAutoQuickReplies("ai",);
        } catch {
          /* non-critical */
        }
      })();
    };

    function scheduleReconnect(): void {
      if (isSuperseded()) { return; }
      if (sseReconnectTimers.has(chatId,)) { return; }
      if (reconnectAttempt >= SSE_MAX_RECONNECT_ATTEMPTS) {
        log.warn("SSE reconnect attempts exhausted", { chatId, attempts: reconnectAttempt, },);
        return;
      }

      const delay = Math.min(SSE_RECONNECT_BASE_MS * 2 ** reconnectAttempt, SSE_RECONNECT_MAX_MS,);
      reconnectAttempt += 1;
      const timer = setTimeout(() => {
        sseReconnectTimers.delete(chatId,);
        if (isSuperseded() || self._generationEventSource?.readyState === EventSource.OPEN) { return; }
        open();
      }, delay,);

      sseReconnectTimers.set(chatId, timer,);
    }

    async function reconcileAndMaybeReconnect(): Promise<void> {
      let active = false;
      let missed = false;
      try {
        const response = await apiFetch(`/api/v1/generation/status/${chatId}`,);
        if (isSuperseded()) { return; }
        const data = await safeResponseJson(response,) as {
          isActive?: boolean;
          lastSeq?: number | null;
        } | null;

        if (data === null) { throw new Error("Malformed JSON response",); }
        if (isSuperseded()) { return; }

        active = Boolean(data.isActive,);
        const serverSeq = typeof data.lastSeq === "number" ? data.lastSeq : null;
        // A server cursor behind the persisted one means the buffer was
        // evicted/recreated; an equal cursor while still active can also be a
        // recreated buffer, so restart replay instead of dropping fresh frames.
        if (
          serverSeq !== null && lastEventId !== null &&
          (serverSeq < lastEventId || (serverSeq === lastEventId && active))
        ) {
          lastEventId = null;
          clearSseLastSeq(chatId,);
        }

        missed = serverSeq !== null && (lastEventId === null ? serverSeq > 0 : serverSeq > lastEventId);
        self.isGenerating = active;
      } catch (error) {
        if (isSuperseded()) { return; }
        log.debug("SSE reconnect status probe failed", {
          chatId,
          error: String(error,),
        },);

        active = true;
        self.isGenerating = active;
      }

      if (active || missed) {
        scheduleReconnect();
        return;
      }

      self.activeAttemptId = null;
      self.generationDetail = null;
      self._cleanupSSE();
      reloadAfterDone();
    }

    const acceptFrame = (event: MessageEvent,): boolean => {
      if (!event.lastEventId) {
        reconnectAttempt = 0;
        return true;
      }

      const id = Number(event.lastEventId,);
      if (!Number.isFinite(id,)) {
        reconnectAttempt = 0;
        return true;
      }

      if (lastEventId !== null && id <= lastEventId) { return false; }
      lastEventId = id;
      reconnectAttempt = 0;
      writeSseLastSeq(chatId, id,);
      return true;
    };

    function open(): void {
      const es = new EventSource(url,);
      generationStreams.set(chatId, es,);
      generationStreamOwners.set(es, chatId,);
      self._generationEventSource = es;

      es.addEventListener("stream-update", (event: MessageEvent,) => {
        if (isStale() || self._generationEventSource !== es) { return; }
        if (!acceptFrame(event,)) { return; }
        self._streamContent = event.data;
        self.renderStreamContainer();
        self.activeAttemptId = chatId;
      },);

      // Harness frames share the stream-update guard pattern (owner-stream
      // check + replay cursor) and render into the same containers.
      wireHarnessStreamFrames(es, {
        accept: (event,) => !(isStale() || self._generationEventSource !== es) && acceptFrame(event,),
        appendContent: (html,) => {
          self._streamContent += html;
          self.renderStreamContainer();
        },
        appendToolCall: (html,) => {
          self._streamToolCalls.push(html,);
          self.renderStreamContainer();
        },
      },);

      es.addEventListener("tool_call", (event: MessageEvent,) => {
        if (isStale() || self._generationEventSource !== es) { return; }
        if (!acceptFrame(event,)) { return; }
        self._streamToolCalls.push(event.data,);
        self.renderStreamContainer();
      },);

      es.addEventListener("pending_message:changed", (event: MessageEvent,) => {
        if (isStale() || self._generationEventSource !== es) { return; }
        if (!acceptFrame(event,)) { return; }
        self.applyPendingMessageState(event.data,);
      },);

      es.addEventListener("harness-turn-started", (event: MessageEvent,) => {
        if (isStale() || self._generationEventSource !== es) { return; }
        if (!acceptFrame(event,)) { return; }
        const data = jsonParseOr<{ turnId?: unknown } | null>(event.data, null,);
        if (typeof data?.turnId === "string" && data.turnId) {
          activeHarnessTurnIds.set(chatId, data.turnId,);
        }
      },);

      es.addEventListener("harness-turn-end", () => {
        if (isStale() || self._generationEventSource !== es) { return; }
        activeHarnessTurnIds.delete(chatId,);
      },);

      // Additive ComfyUI progress (P0-iii): percent/stage beside status
      // events; an intermediate preview img only when the event carries one
      // (current ComfyUI surfaces expose none, so usually absent).
      es.addEventListener("generation.progress", (event: MessageEvent,) => {
        if (isStale() || self._generationEventSource !== es) { return; }
        if (!acceptFrame(event,)) { return; }
        const payload = harnessPayload(event.data,);
        const rawPercent = payload["percent"];
        const percent = typeof rawPercent === "number" && Number.isFinite(rawPercent,)
          ? Math.min(100, Math.max(0, Math.round(rawPercent,),),)
          : null;

        const stage = typeof payload["stage"] === "string" ? payload["stage"] : "";
        self._generationProgressLine = [
          percent === null ? "" : `${percent}%`,
          stage,
        ].filter(Boolean,).join(" · ",);

        const preview = payload["preview"];
        const previewRecord = preview !== null && typeof preview === "object"
          ? preview as Record<string, unknown>
          : null;

        const dataUrl = previewRecord?.["dataUrl"];
        const assetRef = previewRecord?.["assetRef"];
        self._generationProgressPreview = typeof dataUrl === "string" && dataUrl.startsWith("data:image/",)
          ? dataUrl
          : typeof assetRef === "string" && assetRef.startsWith("/",)
          ? assetRef
          : null;

        self.renderStreamContainer();
      },);

      // `harness-turn-end` and `stream-done` are both terminal for a stream;
      // whichever arrives first completes it, and the other is a no-op.
      let completed = false;
      const completeStream = (): void => {
        // A stale stream must not write shared state — a newer chat may own it.
        if (isStale() || self._generationEventSource !== es || completed) { return; }
        completed = true;
        cancelSseReconnect(chatId,);
        clearSseLastSeq(chatId,);

        trackTelemetry("generation.completed", {
          chatId,
        },);

        self.isGenerating = false;
        self.activeAttemptId = null;
        self.generationDetail = null;
        self._streamToolCalls = [];
        self._streamContent = "";
        self._cleanupSSE();
        reloadAfterDone();
      };

      es.addEventListener("stream-done", completeStream,);
      es.addEventListener("harness-turn-end", completeStream,);

      es.addEventListener("stream-error", (event: MessageEvent,) => {
        // A stale stream must not write shared state — a newer chat may own it.
        if (isStale() || self._generationEventSource !== es) { return; }
        cancelSseReconnect(chatId,);
        clearSseLastSeq(chatId,);

        log.warn("generation error via SSE", {
          chatId,
          error: event.data,
        },);

        self.isGenerating = false;
        self.activeAttemptId = null;
        self.generationDetail = null;
        self._streamToolCalls = [];
        self._streamContent = "";
        self._cleanupSSE();

        try {
          const data = parseOr(ErrorEvent, jsonParseOr(event.data, null,), {},);

          self.$dispatch?.("show-toast", {
            type: "error",
            message: data.error ?? t("toasts.generationFailed",),
          },);
        } catch {
          self.$dispatch?.("show-toast", {
            type: "error",
            message: t("toasts.generationFailed",),
          },);
        }
      },);

      es.addEventListener("error", () => {
        if (isStale() || self._generationEventSource !== es) { return; }
        // While CONNECTING the browser reconnects natively, echoing the last
        // id as Last-Event-ID and honoring the server retry directive.
        if (es.readyState !== EventSource.CLOSED) { return; }

        log.debug("SSE connection closed; reconciling with status probe", {
          chatId,
        },);

        self.isGenerating = false;
        void reconcileAndMaybeReconnect();
      },);
    }

    async function validateSeedAndOpen(): Promise<void> {
      if (lastEventId !== null) {
        try {
          const response = await apiFetch(`/api/v1/generation/status/${chatId}`,);
          if (isSuperseded()) { return; }
          const data = await safeResponseJson(response,) as {
            lastSeq?: number | null;
          } | null;

          if (isSuperseded()) { return; }
          const serverSeq = data && typeof data.lastSeq === "number" ? data.lastSeq : null;
          // No buffer or an at-or-behind cursor means the buffer was
          // evicted/recreated; drop the stale cursor so fresh ids are not
          // rejected as duplicates.
          if (serverSeq === null || serverSeq <= lastEventId) {
            lastEventId = null;
            clearSseLastSeq(chatId,);
          }
        } catch (error) {
          if (isSuperseded()) { return; }
          log.debug("SSE initial cursor validation failed", {
            chatId,
            error: String(error,),
          },);

          lastEventId = null;
          clearSseLastSeq(chatId,);
        }
      }

      if (isSuperseded()) { return; }
      open();
    }

    void validateSeedAndOpen();
  },

  ...chatGenerationPolling,

  /**
   * @returns {Promise<void>}
   */
  async cancelGeneration() {
    log.info("cancelGeneration", {
      chatId: this.activeChat,
    },);

    if (!this.activeChat) {
      this.$dispatch?.("show-toast", {
        type: "warning",
        message: t("toasts.noActiveChatToCancel",),
      },);

      return;
    }

    const chatId = this.activeChat;

    // Harness turns never create a generation attempt, so the generation
    // cancel below cannot reach them: when a harness turn is tracked for
    // this chat, post its turn-id cancel first (best-effort; the local
    // teardown in `finally` runs regardless). See harnessTurnCancelUrl.
    const harnessTurnId = activeHarnessTurnIds.get(chatId,) ?? null;
    if (harnessTurnId) {
      try {
        await apiFetch(harnessTurnCancelUrl(harnessTurnId,), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: jsonBody(
            {
              chatId,
              turnId: harnessTurnId,
              reason: "user_cancel",
              source: "user",
              detail: "User cancelled generation",
            },
          ),
        },);
      } catch (error) {
        log.warn("harness turn cancel failed", {
          chatId,
          turnId: harnessTurnId,
          error: String(error,),
        },);
      }
    }

    try {
      const response = await apiFetch("/api/v1/generation/cancel", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: jsonBody(
          {
            chatId,
            reason: "user_cancel",
            source: "user",
            detail: "User cancelled generation",
          },
        ),
      },);

      const parsed: unknown = await safeResponseJson(response,);
      const data = isGenerationCancelPayload(parsed,) ? parsed : null;
      if (data === null) { throw new Error("Malformed JSON response",); }

      if (response.ok && data.ok) {
        this.$dispatch?.("show-toast", { type: "info", message: t("toasts.generationCancelled",), },);
      } else {
        this.$dispatch?.("show-toast", {
          type: "error",
          message: (data.ok ? undefined : data.error) ?? t("toasts.failedCancelGeneration",),
        },);
      }
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkErrorCancellingGeneration",), },);
    } finally {
      // Local teardown must happen even when the server call fails — a stale
      // spinner or a still-open stream would block the composer until the
      // next stream-error / SSE reconnect. Closing the EventSource ends the
      // SSE locally; the server-side abort stops token emission. Stream
      // buffers are left intact so the partial bubble stays visible until
      // the next message load renders the persisted draft.
      activeHarnessTurnIds.delete(chatId,);
      cancelSseReconnect(chatId,);
      sseConnectTokens.delete(chatId,);
      clearSseLastSeq(chatId,);

      // Close and clear only the cancelled chat's own stream. The shared
      // fields are display state for the active chat, so after A -> B -> A
      // they may belong to B: an unowned handle is the legacy single-stream
      // shape and still treated as the cancelled chat's.
      const ownedStream = generationStreams.get(chatId,);
      if (ownedStream) {
        ownedStream.close();
        generationStreams.delete(chatId,);
      }

      const sharedStream = this._generationEventSource;
      const sharedOwner = sharedStream ? generationStreamOwners.get(sharedStream,) : undefined;
      const sharedIsCancelledChat = !sharedStream || sharedOwner === undefined || sharedOwner === chatId;
      if (this.activeChat === chatId && sharedIsCancelledChat) {
        this.isGenerating = false;
        this.activeAttemptId = null;
        sharedStream?.close();
        this._generationEventSource = null;
      }
    }
  },

  /**
   * @returns {void}
   */
  renderStreamContainer() {
    const container = document.querySelector("#stream-container",);
    if (!container) { return; }
    const DOMPurify = getDOMPurify();
    // Job-status line is plain server text (op/state/step identifiers); the
    // ⚙ prefix + div are the only markup and DOMPurify passes text through.
    const statusHtml = this._jobStatusLine
      ? `<div class="job-status-line">⚙ ${this._jobStatusLine}</div>`
      : "";

    const progressHtml = this._generationProgressLine
      ? `<div class="job-status-line">${escapeHtml(this._generationProgressLine,)}</div>`
      : "";

    const previewHtml = this._generationProgressPreview
      ? `<img class="generation-progress-preview" src="${escapeHtml(this._generationProgressPreview,)}" alt="">`
      : "";

    const html = `${statusHtml}${progressHtml}${previewHtml}${this._streamToolCalls.join("",)}${this._streamContent}`;
    if (DOMPurify) {
      // eslint-disable-next-line no-restricted-syntax -- sanitized pattern: DOMPurify.sanitize(html, SANITIZE_CONFIG) + addTableCardLabels; text-only fallback below when sanitizer is unavailable
      container.innerHTML = addTableCardLabels(DOMPurify.sanitize(html, SANITIZE_CONFIG,),);
      return;
    }

    // Fail-safe: sanitizer unavailable — render as text, never raw HTML.
    const pre = document.createElement("pre",);
    pre.textContent = html;
    container.replaceChildren(pre,);
  },

  /**
   * @returns {void}
   */
  _cleanupSSE() {
    if (this._generationEventSource) {
      const owner = generationStreamOwners.get(this._generationEventSource,);
      if (owner && generationStreams.get(owner,) === this._generationEventSource) {
        generationStreams.delete(owner,);
      }

      this._generationEventSource.close();
      this._generationEventSource = null;
    }

    this._streamToolCalls = [];
    this._streamContent = "";
    this._jobStatusLine = "";
    this._generationProgressLine = "";
    this._generationProgressPreview = null;
    const container = document.querySelector("#stream-container",);
    if (container) { container.replaceChildren(); }
  },
};
