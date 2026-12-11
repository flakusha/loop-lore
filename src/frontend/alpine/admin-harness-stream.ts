// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Client half of `GET /api/v1/harness/stream` (src/routes/harness/stream.ts).
 *
 * The route emits named `run` frames — a runs-summary row plus the dispatching
 * profile — for each NEW exec-log record, and `jobs` frames carrying the
 * pending permission asks. Both are read-only: the panel renders a compact
 * summary, never the raw payload. EventSource owns reconnection; this module
 * opens at most one stream and closes it when the panel teardown runs.
 */
import { t, } from "./i18n";
import { jsonParseOr, } from "./json";

/** The two named events the route sends. */
export type HarnessStreamEventName = "run" | "jobs";

/** A finished run (one exec-log record) or the pending-ask count. */
export type HarnessStreamFrame =
  | { kind: "run"; result: string; profile: string | null }
  | { kind: "jobs"; count: number };

/**
 * Decode one SSE frame, returning null on wire drift.
 * @param name - the SSE event name
 * @param raw - the frame's JSON data
 * @returns the compact frame, or null when the route shape does not match
 */
export function parseHarnessStreamFrame(name: HarnessStreamEventName, raw: string,): HarnessStreamFrame | null {
  const value = jsonParseOr<Record<string, unknown>>(raw, {},);
  if (typeof value !== "object" || Array.isArray(value,)) { return null; }

  if (name === "run") {
    if (typeof value.runId !== "string" || typeof value.result !== "string") { return null; }
    const profile = typeof value.profile === "string" ? value.profile : null;
    return { kind: "run", result: value.result, profile, };
  }

  if (!Array.isArray(value.items,)) { return null; }
  return { kind: "jobs", count: value.items.length, };
}

/**
 * Format a decoded frame as one compact localized line.
 * @param frame - the decoded frame
 * @returns the summary text
 */
export function formatHarnessStreamFrame(frame: HarnessStreamFrame,): string {
  if (frame.kind === "jobs") { return t("harnessQueue.streamJobs", { count: frame.count, },); }
  return t("harnessQueue.streamRun", {
    result: frame.result,
    profile: frame.profile ?? "—",
  },);
}

/** State the subscription owns (the queue panel supplies this). */
export interface HarnessStreamHost {
  /** Latest compact frame line. */
  liveFrame: string;
  /** The one live EventSource, or null. */
  _harnessStream: EventSource | null;
  /** Reload the queue after a finished run. */
  load(): Promise<void>;
}

/**
 * Open the read-only harness stream once for this host.
 *
 * A `run` frame means a NEW exec-log record (a finished run), so it reloads
 * the queue; `jobs` frames only update the summary. No error handler is
 * installed: the browser reconnects an open EventSource on its own.
 * @param host - the queue panel state
 * @returns void
 */
export function connectHarnessStream(host: HarnessStreamHost,): void {
  if (host._harnessStream || typeof EventSource === "undefined") { return; }
  const source = new EventSource("/api/v1/harness/stream",);
  host._harnessStream = source;

  const listen = (name: HarnessStreamEventName,) => (event: Event,): void => {
    if (!(event instanceof MessageEvent)) { return; }
    const frame = parseHarnessStreamFrame(name, event.data,);
    if (!frame) { return; }
    host.liveFrame = formatHarnessStreamFrame(frame,);
    if (frame.kind === "run") { void host.load(); }
  };

  source.addEventListener("run", listen("run",),);
  source.addEventListener("jobs", listen("jobs",),);
}

/**
 * Close the host's harness stream and drop its last frame.
 * @param host - the queue panel state
 * @returns void
 */
export function disconnectHarnessStream(host: HarnessStreamHost,): void {
  host._harnessStream?.close();
  host._harnessStream = null;
  host.liveFrame = "";
}
