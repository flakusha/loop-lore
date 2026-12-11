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

/** Start draining `stream` into a text collector. */
export function collectStream(stream: ReadableStream<Uint8Array> | null,): StreamCollector {
  if (!stream) {
    // No pipe to drain; stop is a deliberate no-op.
    const noop = () => {/* nothing to cancel */};
    return { done: Promise.resolve(), text: () => "", stop: noop, };
  }

  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let stopped = false;
  const done = (async () => {
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done || stopped) { break; }
        text += decoder.decode(chunk.value, { stream: true, },);
      }

      if (!stopped) { text += decoder.decode(); }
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
    text: () => text,
    stop: () => {
      stopped = true;
      try {
        void reader.cancel().catch(() => undefined);
      } catch { /* already drained */ }
    },
  };
}
