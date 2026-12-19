// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI generation stream — SSE over `fetch`.
 *
 * EventSource cannot carry `Authorization`, and the stream route is authorized
 * (src/generation/generation-routes/stream.ts), so the browser bridge's
 * `EventSource` pattern is not available here. This is the smallest client that
 * reads the SAME wire contract (`stream-update` / `tool_call` / `stream-done`
 * / `stream-error`) that the web and egui surfaces consume.
 *
 * Updates are HTML on the wire (the web puts event.data straight into a DOM
 * node); the TUI strips tags before rendering. Replay on reconnect is handled
 * by the server's StreamBuffer — this client has no id/reconnect state.
 */
import { API_BASE, } from "./api";
import type { ChatHost, } from "./types";

// Bound at import time: TUI unit tests replace globalThis.fetch with a queued
// stub for the POST under test; the stream must not consume that same queue.
const ambientFetch = globalThis.fetch;
const defaultFetch: StreamFetch = (input, init,) => ambientFetch(input, init,);

/** Reconnect attempts after a dropped stream before reporting the error. */
const MAX_RECONNECTS = 3;

/** Callbacks the host supplies for one chat stream. */
export interface StreamCallbacks {
  /** One accumulated content snapshot, already converted to plain text. */
  onUpdate(content: string,): void;
  /** One-line summary of a tool call the generation ran. */
  onToolCall?(summary: string,): void;
  /** Terminal event: no more updates for this generation. */
  onDone(): void;
  /** Non-terminal failure: caller keeps its polling fallback. */
  onError(message: string,): void;
}

/** Injectable fetch seam (tests pass a Response-producing stub). */
export type StreamFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

/** Options for {@link openChatStream}. */
export interface ChatStreamOptions {
  chatId: string;
  sessionToken?: string;
  callbacks: StreamCallbacks;
  /** Defaults to ambient fetch. */
  fetchFn?: StreamFetch;
  /** Backoff base between reconnects; defaults to 250ms (tests shrink it). */
  reconnectDelayMs?: number;
}

/** Handle used to stop a stream when chat switches or the send settles. */
export interface ChatStreamSubscription {
  close(): void;
}

/**
 * Convert one wire payload to displayable text. Tags are dropped, block ends
 * become newlines, and the five entities the generation buffer emits are
 * decoded. `&amp;` is last so `&amp;lt;` does not turn into a tag opener.
 * @param html - raw `data:` payload from a stream-update frame
 * @returns plain text
 */
export function streamText(html: string,): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n",)
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n",)
    .replace(/<[^>]*>/g, "",)
    .replace(/&lt;/g, "<",)
    .replace(/&gt;/g, ">",)
    .replace(/&quot;/g, '"',)
    .replace(/&#39;/g, "'",)
    .replace(/&nbsp;/g, " ",)
    .replace(/&amp;/g, "&",)
    .trim();
}

/**
 * Dispatch one SSE frame. Comment/keepalive lines carry no event and are
 * ignored. Returns true on a terminal frame (`stream-done` / `stream-error`).
 * @param frame - raw frame text without its trailing blank line
 * @param callbacks - host sinks
 * @returns whether the stream ended
 */
export function dispatchFrame(frame: string, callbacks: StreamCallbacks,): boolean {
  let event = "";
  const data: string[] = [];
  for (const line of frame.replaceAll("\r\n", "\n",).split("\n",)) {
    if (line.startsWith(":",) || line === "") { continue; }
    if (line.startsWith("event:",)) {
      event = line.slice(6,).trim();
    } else if (line.startsWith("data:",)) {
      const value = line.slice(5,);
      data.push(value.startsWith(" ",) ? value.slice(1,) : value,);
    }
  }

  if (event === "stream-update") {
    callbacks.onUpdate(streamText(data.join("\n",),),);
    return false;
  }

  if (event === "stream-done") {
    callbacks.onDone();
    return true;
  }

  if (event === "stream-error") {
    callbacks.onError(data.join("\n",) || "generation stream error",);
    return true;
  }

  if (event === "tool_call") {
    callbacks.onToolCall?.(toolCallSummary(data.join("\n",),),);
    return false;
  }

  // Unknown events are display-only chrome the TUI does not render; the
  // token snapshots in stream-update already carry the prose.
  return false;
}

/**
 * Collapse a `tool_call` payload to one line. The payload is the rendered
 * block from the server (`<details><summary>…<code>name</code></summary>
 * <pre>args</pre></details>`); {@link streamText} strips it back to text.
 * @param html - the event's html payload
 * @returns `Call tool: name args`, whitespace-collapsed and length-capped
 */
export function toolCallSummary(html: string,): string {
  const line = streamText(html,).replace(/\s+/g, " ",).trim();
  return line.length > 100 ? `${line.slice(0, 99,)}…` : line;
}

/** Whether a frame carries a named event (comments/keepalives do not). */
function frameHasEvent(frame: string,): boolean {
  return /(?:^|\n)event:/.test(frame,);
}

/**
 * Open the generation stream. Network failures are reported through
 * `callbacks.onError` — never thrown — so callers keep their polling fallback.
 * @param options - chat id, optional bearer token and host callbacks
 * @returns a subscription the caller closes when the send settles
 */
export function openChatStream(options: ChatStreamOptions,): ChatStreamSubscription {
  const { chatId, sessionToken, callbacks, fetchFn = defaultFetch, reconnectDelayMs = 250, } = options;
  const abort = new AbortController();
  let closed = false;
  // Events received so far = the next sequence number, replayed by the server
  // from `Last-Event-ID`. The server never emits `id:` lines, so this count is
  // the only id the client can send; a trimmed ring buffer makes it an
  // undercount (duplicate snapshots), never a gap. Duplicates are harmless:
  // each update carries the accumulated snapshot.
  let lastEventId = 0;

  const close = (): void => {
    if (closed) { return; }
    closed = true;
    abort.abort();
  };

  /** One connection; true when a reconnect could still make progress. */
  const readOnce = async (): Promise<boolean> => {
    try {
      const response = await fetchFn(
        `${API_BASE}/api/v1/generation/stream/${encodeURIComponent(chatId,)}`,
        {
          headers: {
            Accept: "text/event-stream",
            ...(sessionToken ? { Authorization: `Bearer ${sessionToken}`, } : {}),
            ...(lastEventId > 0 ? { "Last-Event-ID": String(lastEventId,), } : {}),
          },
          signal: abort.signal,
        },
      );

      if (!response.ok || response.body === null) {
        callbacks.onError(`HTTP ${response.status}`,);
        close();
        return false;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      while (!closed) {
        const { done, value, } = await reader.read();
        if (done) { return true; } // body ended without a terminal frame
        pending += decoder.decode(value, { stream: true, },).replaceAll("\r\n", "\n",);

        let split = pending.indexOf("\n\n",);
        while (split !== -1) {
          const frame = pending.slice(0, split,);
          pending = pending.slice(split + 2,);
          if (frameHasEvent(frame,)) { lastEventId += 1; }
          if (dispatchFrame(frame, callbacks,)) {
            close();
            return false;
          }

          split = pending.indexOf("\n\n",);
        }
      }

      return false; // closed by the caller
    } catch (error: unknown) {
      if (closed || (error instanceof Error && error.name === "AbortError")) { return false; }
      return true; // network failure: retry from the last event
    }
  };

  void (async () => {
    for (let attempt = 0; !closed && attempt <= MAX_RECONNECTS; attempt++) {
      if (attempt > 0) {
        await new Promise((resolve,) => setTimeout(resolve, reconnectDelayMs * attempt,));
        if (closed) { return; }
      }

      if (!(await readOnce())) { return; }
    }

    // Retries exhausted: report once so the caller falls back to polling.
    if (!closed) {
      callbacks.onError("generation stream disconnected",);
      close();
    }
  })();

  return { close, };
}

/**
 * Subscribe to the active chat stream for a send. Stale chats are ignored,
 * the typing row yields to the first token, and every terminal event clears
 * the live row. No chat id means no stream to open.
 * @param host - chat widget host
 * @returns a subscription the send closes when it settles
 */
export function openSendStream(host: ChatHost,): ChatStreamSubscription {
  const chatId = host.chatId;
  if (!chatId) { return { close: () => undefined, }; }

  return openChatStream({
    chatId,
    sessionToken: host.sessionToken,
    callbacks: {
      onUpdate: (content,) => {
        if (host.chatId !== chatId) { return; }
        host.hideTyping();
        host.setStreamContent?.(content,);
      },
      onDone: () => {
        if (host.chatId === chatId) { host.setStreamContent?.(null,); }
      },
      onError: () => {
        if (host.chatId === chatId) { host.setStreamContent?.(null,); }
      },
      onToolCall: (summary,) => {
        if (host.chatId === chatId) { host.addToolRow?.(summary,); }
      },
    },
  },);
}
