// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Drain a child-process pipe into text.
 *
 * Drained bytes survive a cancelled read so timeout results keep partial
 * output. Shared by the local blender/python bridges.
 */

/** Drained bytes survive a cancelled read so timeout results keep partial output. */
export interface StreamCollector {
  /** Resolves when the pipe is fully drained (or the reader is cancelled). */
  done: Promise<void>;
  /** Bytes decoded so far. */
  text: () => string;
  /** Stop draining; already-read bytes stay available. */
  stop: () => void;
}

/** Marker appended to retained text when a cap cut the stream short. */
export const STREAM_TRUNCATION_MARKER = "…[truncated]";

/** Options for {@link collectStream}. */
export interface CollectStreamOptions {
  /**
   * Cap on retained characters. The stream keeps draining past the cap
   * (bytes are discarded) so the producer never blocks on a full pipe;
   * retained text gains {@link STREAM_TRUNCATION_MARKER} when cut.
   * Absent means unbounded (legacy behaviour).
   */
  maxChars?: number;
}

/** Start draining `stream` into a text collector. */
export function collectStream(
  stream: ReadableStream<Uint8Array> | null,
  options: CollectStreamOptions = {},
): StreamCollector {
  if (!stream) {
    // No pipe to drain; stop is a deliberate no-op.
    const noop = () => {/* nothing to cancel */};
    return { done: Promise.resolve(), text: () => "", stop: noop, };
  }

  const cap = options.maxChars !== undefined && Number.isFinite(options.maxChars,)
    ? Math.max(0, Math.floor(options.maxChars,),)
    : Number.POSITIVE_INFINITY;

  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let truncated = false;
  let stopped = false;

  const append = (decoded: string,) => {
    if (truncated || decoded === "") { return; }
    if (text.length + decoded.length <= cap) {
      text += decoded;
    } else {
      text = (text + decoded).slice(0, cap,);
      truncated = true;
    }
  };

  const done = (async () => {
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done || stopped) { break; }
        append(decoder.decode(chunk.value, { stream: true, },),);
      }

      if (!stopped) { append(decoder.decode(),); }
    } catch {
      // A killed child can close a pipe mid-read; keep bytes already read.
    } finally {
      try {
        reader.releaseLock();
      } catch { /* reader already cancelled */ }
    }
  })();

  return {
    done,
    text: () => truncated ? text + STREAM_TRUNCATION_MARKER : text,
    stop: () => {
      stopped = true;
      try {
        void reader.cancel().catch(() => undefined);
      } catch { /* already drained */ }
    },
  };
}
