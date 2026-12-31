// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Prompt/turn trace inspector (why-this-output) Alpine state module.
 *
 * Fetches the bounded trace route for a chat message and exposes its
 * persisted turn reconstruction (model/provider, usage/latency, layer
 * sections, attempts/status, aux trail) for the trace-inspector template.
 * Self-contained: merge `chatTraceInspector` into the chat state (or register
 * it with Alpine.data) and open it from a message action.
 */
import { safeResponseJson, } from "../../utils";
import {
  buildTraceViewModel,
  type ChatTraceInspectorState,
  traceErrorMessage,
  unwrapTracePayload,
} from "./chat-trace-inspector-view";

export {
  buildTraceViewModel,
  type ChatTraceAttempt,
  type ChatTraceAuxCall,
  type ChatTraceData,
  type ChatTraceInspectorState,
  type ChatTraceMessage,
  type ChatTraceViewModel,
} from "./chat-trace-inspector-view";

/**
 * Create one inspector state instance (suitable for Alpine `x-data`).
 * @returns reactive-friendly state object with open/refresh/close actions
 */
export function chatTraceInspector(): ChatTraceInspectorState {
  let requestSeq = 0;

  async function load(self: ChatTraceInspectorState, chatId: string, messageId: string,): Promise<void> {
    if (!chatId || !messageId) {
      self.open = true;
      self.loading = false;
      self.error = "chatId and messageId are required";
      self.trace = null;
      self.view = null;
      return;
    }

    const seq = ++requestSeq;
    self.open = true;
    self.loading = true;
    self.error = null;
    self.chatId = chatId;
    self.messageId = messageId;
    self.trace = null;
    self.view = null;

    try {
      const url = `/api/v1/chats/${encodeURIComponent(chatId,)}/trace/${encodeURIComponent(messageId,)}`;
      const res = await globalThis.apiFetch(url, { method: "GET", } as RequestInit,);
      const payload = await safeResponseJson(res,);
      if (!res.ok) {
        const failure = new Error("Request failed",) as Error & { status?: number; body?: unknown };
        failure.status = res.status;
        failure.body = payload;
        throw failure;
      }

      const trace = unwrapTracePayload(payload,);
      if (!trace) { throw new Error("Malformed trace response",); }
      if (seq !== requestSeq) { return; }
      self.trace = trace;
      self.view = buildTraceViewModel(trace,);
      self.loading = false;
    } catch (error) {
      if (seq !== requestSeq) { return; }
      self.trace = null;
      self.view = null;
      self.loading = false;
      self.error = traceErrorMessage(error,);
    }
  }

  return {
    open: false,
    loading: false,
    error: null,
    chatId: null,
    messageId: null,
    trace: null,
    view: null,
    async openTrace(chatId: string, messageId: string,) {
      await load(this, chatId, messageId,);
    },
    async refresh() {
      if (!this.chatId || !this.messageId) {
        this.loading = false;
        return;
      }

      await load(this, this.chatId, this.messageId,);
    },
    closeTrace() {
      requestSeq++;
      this.open = false;
      this.loading = false;
      this.error = null;
      this.chatId = null;
      this.messageId = null;
      this.trace = null;
      this.view = null;
    },
    dismissError() {
      this.error = null;
    },
  };
}

// Expose global helper for x-data="chatTraceInspector()". See chat-state-global.ts.
const g = globalThis as Record<string, unknown>;
g.chatTraceInspector = chatTraceInspector;
