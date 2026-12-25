// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { escapeHtml, } from "../html-escape";
import { harnessPayload, } from "./chat-generation-polling";

export interface HarnessStreamFrameDeps {
  /**
   * Gate every frame before its payload is parsed: false when the stream is
   * stale/superseded or the frame id was already accepted (replayed).
   */
  accept: (event: MessageEvent,) => boolean;
  /** Append rendered HTML to the shared stream content and re-render. */
  appendContent: (html: string,) => void;
  /** Append a rendered tool-call row and re-render. */
  appendToolCall: (html: string,) => void;
}

/**
 * Wire the harness SSE frame handlers (`harness-chunk`, `harness-thinking`,
 * `harness-tool-call`, `harness-tool-result`) onto a generation stream. Every
 * frame must pass `deps.accept` first so late frames from superseded streams
 * and post-reconnect replays never duplicate content or tool rows.
 */
export function wireHarnessStreamFrames(es: EventSource, deps: HarnessStreamFrameDeps,): void {
  es.addEventListener("harness-chunk", (event: MessageEvent,) => {
    if (!deps.accept(event,)) { return; }
    const text = harnessPayload(event.data,)["text"];
    if (typeof text !== "string" || !text) { return; }
    deps.appendContent(escapeHtml(text,).replace(/\n/g, "<br>",),);
  },);

  es.addEventListener("harness-thinking", (event: MessageEvent,) => {
    if (!deps.accept(event,)) { return; }
    const text = harnessPayload(event.data,)["text"];
    if (typeof text !== "string" || !text) { return; }
    deps.appendContent(`<div class="harness-thinking">${escapeHtml(text,).replace(/\n/g, "<br>",)}</div>`,);
  },);

  es.addEventListener("harness-tool-call", (event: MessageEvent,) => {
    if (!deps.accept(event,)) { return; }
    const payload = harnessPayload(event.data,);
    const name = typeof payload["name"] === "string" ? payload["name"] : "tool";
    const kind = typeof payload["kind"] === "string" && payload["kind"] ? ` · ${payload["kind"]}` : "";
    deps.appendToolCall(`<div class="harness-tool-call">${escapeHtml(name,)}${escapeHtml(kind,)}</div>`,);
  },);

  es.addEventListener("harness-tool-result", (event: MessageEvent,) => {
    if (!deps.accept(event,)) { return; }
    const payload = harnessPayload(event.data,);
    const status = typeof payload["status"] === "string" ? payload["status"] : "";
    const failed = payload["toolError"] === true ? " (error)" : "";
    deps.appendToolCall(`<div class="harness-tool-result">${escapeHtml(status,)}${failed}</div>`,);
  },);
}
