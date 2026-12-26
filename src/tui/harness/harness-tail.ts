// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only live tail of harness SSE events (`GET /api/v1/harness/stream`).
 * Connects with fetch + streaming body reader (no EventSource dep). The pane
 * keeps the last N formatted lines; no mutation, no settings writes.
 */
import { jsonParseOr, } from "../../utils";
import { API_BASE, } from "../chat";
import { glyph, } from "../glyphs";
import { escapeMarkup, } from "../markup";
import { MenuList, } from "../menu";

const MAX_LINES = 20;
const MAX_VISIBLE = 6;
// Bound the unterminated line and pending frame: neither may grow for the connection's life.
const MAX_BUFFER_CHARS = 64 * 1024;
const MAX_DATA_LINES = 64;

type TailFetch = (url: string, init?: RequestInit,) => Promise<Response>;
let _tailFetch: TailFetch = (url, init,) => globalThis.fetch(url, init,);

/** @internal test seam: inject the stream fetch. */
export function setTailFetch(fn: TailFetch,): void {
  _tailFetch = fn;
}

/** Compact one-line text for a `run` SSE event. */
export function formatTailRun(data: unknown,): string {
  if (typeof data !== "object" || data === null) { return "[run] ?"; }
  const row = data as Record<string, unknown>;
  const profile = typeof row["profile"] === "string" ? row["profile"] : "?";
  const result = typeof row["result"] === "string"
    ? row["result"]
    : typeof row["status"] === "string"
    ? row["status"]
    : "?";

  const task = typeof row["task"] === "string" && row["task"] !== ""
    ? row["task"]
    : typeof row["runId"] === "string"
    ? row["runId"]
    : "";

  return `[run] ${profile} ${result} ${task}`.trim();
}

/** Compact one-line text for a `jobs` SSE event. */
export function formatTailJobs(data: unknown,): string {
  if (typeof data !== "object" || data === null) { return "[jobs] 0 pending"; }
  const row = data as Record<string, unknown>;
  const items = Array.isArray(row["items"],) ? row["items"] : [];
  return `[jobs] ${items.length} pending`;
}

/** Observation only: no writes, no queue/report mutation. */
export class HarnessTail {
  private items: string[] = [];
  private error: string | null = null;
  private abort: AbortController | null = null;
  private connected = false;
  private readonly menu: MenuList;
  private readonly requestRender: () => void;

  /**
   * @param requestRender - repaint hook so incoming events redraw the overlay
   */
  constructor(requestRender: () => void,) {
    this.requestRender = requestRender;
    this.menu = new MenuList({
      rows: () => this.rows(),
      onSelect: () => {
        /* read-only */
      },
      vi: true,
    },);

    this.menu.setHeight(MAX_VISIBLE,);
  }

  /** @returns buffered tail lines */
  getItems(): readonly string[] {
    return this.items;
  }

  /** @returns true when at least one line is buffered */
  hasItems(): boolean {
    return this.items.length > 0;
  }

  /** @returns true when the pane has something to render (lines, error or live connection) */
  hasContent(): boolean {
    return this.items.length > 0 || this.error !== null || this.connected;
  }

  /**
   * Connect (or reconnect) to the harness SSE stream.
   * Resolves once the initial response is known; reading continues in background.
   * @param sessionToken - admin session token
   */
  async load(sessionToken: string | undefined,): Promise<void> {
    this.stop();
    this.error = null;
    const ctrl = new AbortController();
    this.abort = ctrl;

    try {
      const headers: Record<string, string> = {};
      if (sessionToken) { headers["Authorization"] = `Bearer ${sessionToken}`; }
      const res = await _tailFetch(`${API_BASE}/api/v1/harness/stream`, { headers, signal: ctrl.signal, },);
      if (ctrl.signal.aborted) { return; }
      if (!res.ok) {
        this.error = res.status === 401 || res.status === 403
          ? "admin only"
          : res.status === 503
          ? "harness runtime not composed"
          : `HTTP ${res.status}`;

        this.requestRender();
        return;
      }

      this.connected = true;
      this.requestRender();
      void this.readLoop(res, ctrl,);
    } catch (err) {
      if (ctrl.signal.aborted) { return; }
      this.error = err instanceof Error ? err.message : "stream unavailable";
      this.requestRender();
    }
  }

  /** Abort the active stream connection, if any. */
  stop(): void {
    if (this.abort) {
      this.abort.abort();
      this.abort = null;
    }

    this.connected = false;
  }

  /** Route navigation keys to the row cursor; no key mutates state. */
  handleInput(data: string,): void {
    this.menu.handleInput(data,);
  }

  /**
   * The connection/load error, when there are no lines to show beside it.
   * @returns the message, or null
   */
  loadError(): string | null {
    return this.items.length === 0 ? this.error : null;
  }

  /**
   * Render the tail block.
   * @param width - inner width
   * @param focused - true when cursor owns this pane
   */
  render(width: number, focused: boolean,): readonly string[] {
    if (this.items.length === 0 && this.error === null && !this.connected) { return []; }
    const marker = focused ? ` ${glyph("arrowLeft",)}` : "";
    const lines: string[] = [`{bold}Tail${marker}{/bold}`,];
    if (this.items.length > 0) {
      lines.push(...this.menu.render(width,),);
      // A closed stream is a visible state, not a silent stop: the buffered
      // lines stay and the last line says why nothing new arrives.
      if (!this.connected) {
        lines.push(`{red-fg}${escapeMarkup(this.error ?? "disconnected",)}{/red-fg}`,);
      }
    } else if (this.error === null) {
      lines.push(
        this.connected ? `{gray-fg}(listening){/gray-fg}` : `{gray-fg}(disconnected){/gray-fg}`,
      );
    }

    lines.push(`{gray-fg}[Tab] switch list{/gray-fg}`,);
    return lines;
  }

  private push(line: string,): void {
    this.items.push(line,);
    if (this.items.length > MAX_LINES) {
      this.items = this.items.slice(-MAX_LINES,);
    }

    this.menu.resetCursor();
    this.requestRender();
  }

  private rows(): string[] {
    return this.items.map((line,) => escapeMarkup(line,));
  }

  private async readLoop(res: Response, ctrl: AbortController,): Promise<void> {
    if (!res.body) {
      this.connected = false;
      this.error = "stream unavailable";
      this.requestRender();
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let eventName = "";
    let dataLines: string[] = [];
    let overflowed = false;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) { break; }
        if (ctrl.signal.aborted) { break; }
        buffer += decoder.decode(chunk.value, { stream: true, },).replace(/\r\n/g, "\n",);
        let nl = buffer.indexOf("\n",);
        while (nl !== -1) {
          const line = buffer.slice(0, nl,);
          buffer = buffer.slice(nl + 1,);
          if (line === "") {
            this.dispatchFrame(eventName, dataLines,);
            eventName = "";
            dataLines = [];
          } else if (line.startsWith(":",)) {
            // keepalive/comment
          } else if (line.startsWith("event:",)) {
            eventName = line.slice("event:".length,).trim();
          } else if (line.startsWith("data:",)) {
            dataLines.push(line.slice("data:".length,).trimStart(),);
            if (dataLines.length > MAX_DATA_LINES) {
              overflowed = true;
              break;
            }
          }

          nl = buffer.indexOf("\n",);
        }

        // Complete lines were drained above; only the unterminated tail is retained.
        if (!overflowed && buffer.length > MAX_BUFFER_CHARS) { overflowed = true; }
        if (overflowed) { break; }
      }

      if (overflowed) {
        // Drop the partial frame; abort lets the catch/finally path release the reader.
        this.connected = false;
        this.error = "stream unavailable";
        this.requestRender();
        ctrl.abort();
      } else if (!ctrl.signal.aborted) {
        // The server closed the stream: repaint so the disconnect marker shows.
        this.connected = false;
        this.requestRender();
      }
    } catch (err) {
      if (ctrl.signal.aborted) { return; }
      this.connected = false;
      this.error = err instanceof Error ? err.message : "stream unavailable";
      this.requestRender();
    } finally {
      try {
        reader.releaseLock();
      } catch { /* ignore */ }
    }
  }

  private dispatchFrame(eventName: string, dataLines: readonly string[],): void {
    if (eventName === "" || dataLines.length === 0) { return; }
    const raw = dataLines.join("\n",);
    const parsed = jsonParseOr<unknown>(raw, null,);
    if (parsed === null || typeof parsed !== "object") { return; }

    if (eventName === "run") {
      this.push(formatTailRun(parsed,),);
    } else if (eventName === "jobs") {
      this.push(formatTailJobs(parsed,),);
    }
  }
}
