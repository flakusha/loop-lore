// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Streaming SSE tail behind `lolo harness stream`. Frames are parsed from the
 * existing `/api/v1/harness/stream` route and forwarded to a caller callback.
 * Reading is bounded by `maxFrames` and by an abort timeout so the command
 * never hangs forever; both endings are normal success.
 */

import { safeJsonParse, } from "../utils";
import {
  type HarnessOptions,
  openHarnessStream,
} from "./harness-client";
import type { HeadlessResult, } from "./headless";

/** Default upper bound for reading the harness SSE stream. */
export const HARNESS_STREAM_DEFAULT_TIMEOUT_MS = 30_000;

/** One parsed SSE frame delivered to the callback. */
export interface HarnessStreamFrame {
  event: string;
  data: unknown;
}

/** Options for {@link harnessStream}. */
export interface HarnessStreamOptions extends HarnessOptions {
  /** Stop after this many frames; unset reads until the stream closes or times out. */
  maxFrames?: number;
  /** Abort timeout in milliseconds (default {@link HARNESS_STREAM_DEFAULT_TIMEOUT_MS}). */
  timeoutMs?: number;
  /** Invoked once per parsed frame before the read loop continues. */
  onFrame?: (event: string, data: unknown,) => void;
}

/** Result arm for {@link harnessStream}; data carries the delivered frame count. */
export type HarnessStreamResult = HeadlessResult<{ frames: number }>;

function parseFrame(raw: string,): { event: string; data: string } | undefined {
  let event = "message";
  const dataLines: string[] = [];
  for (const line of raw.split("\n",)) {
    if (line === "" || line.startsWith(":",)) { continue; }
    const colon = line.indexOf(":",);
    const field = colon === -1 ? line : line.slice(0, colon,);
    let value = colon === -1 ? "" : line.slice(colon + 1,);
    if (value.startsWith(" ",)) { value = value.slice(1,); }
    if (field === "event") { event = value; }
    else if (field === "data") { dataLines.push(value,); }
  }

  if (dataLines.length === 0) { return undefined; }
  return { event, data: dataLines.join("\n",), };
}

/**
 * Read SSE frames from `GET /api/v1/harness/stream`.
 * @param options - token/base resolution, frame limit/timeout and frame callback.
 * @returns `{ frames }` on a bounded end; error arm on transport/non-2xx/parse failure.
 */
export async function harnessStream(
  options: HarnessStreamOptions = {},
): Promise<HarnessStreamResult> {
  const maxFrames = options.maxFrames ?? Number.POSITIVE_INFINITY;
  const timeoutMs = options.timeoutMs ?? HARNESS_STREAM_DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let frames = 0;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
    void reader?.cancel().catch(() => undefined);
  }, timeoutMs,);

  try {
    const opened = await openHarnessStream("/api/v1/harness/stream", {
      apiBase: options.apiBase,
      token: options.token,
      signal: controller.signal,
    },);

    if (!opened.ok) {
      return timedOut ? { ok: true, data: { frames, }, } : opened;
    }

    if (!opened.response.body) {
      return { ok: false, error: "Harness stream response has no body", };
    }

    reader = opened.response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const emitFrame = (raw: string,): HarnessStreamResult | undefined => {
      const frame = parseFrame(raw,);
      if (frame === undefined) { return undefined; }
      const parsed = safeJsonParse<unknown>(frame.data,);
      if (!parsed.ok) {
        return { ok: false, error: `Invalid SSE frame data for event ${frame.event}`, };
      }

      frames += 1;
      options.onFrame?.(frame.event, parsed.value,);
      return frames >= maxFrames ? { ok: true, data: { frames, }, } : undefined;
    };

    const drain = (): HarnessStreamResult | undefined => {
      // A trailing \r is kept so a CRLF split across chunks still collapses.
      buffer = buffer.replace(/\r\n/g, "\n",);
      let idx: number;
      while ((idx = buffer.indexOf("\n\n",)) >= 0) {
        const raw = buffer.slice(0, idx,);
        buffer = buffer.slice(idx + 2,);
        if (raw.trim() === "") { continue; }
        const outcome = emitFrame(raw,);
        if (outcome !== undefined) { return outcome; }
      }

      return undefined;
    };

    for (;;) {
      const { done, value, } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        const outcome = drain();
        if (outcome !== undefined) { return outcome; }
        break;
      }

      buffer += decoder.decode(value, { stream: true, },);
      const outcome = drain();
      if (outcome !== undefined) { return outcome; }
    }

    return { ok: true, data: { frames, }, };
  } catch (error: unknown) {
    if (timedOut) { return { ok: true, data: { frames, }, }; }
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  } finally {
    clearTimeout(timer,);
    controller.abort();
    if (reader !== undefined) {
      try {
        await reader.cancel();
      } catch {
        // Stream already closed or cancelled.
      }

      try {
        reader.releaseLock();
      } catch {
        // Reader lock already released.
      }
    }
  }
}
