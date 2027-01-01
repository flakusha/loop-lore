// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { normalizeMaxSize, } from "../safe-buffer/constants";

/**
 * Read a response body incrementally under a byte budget. `response.text()`
 * buffers an arbitrarily large (chunked or gzip/br) body before the size
 * check could run; this cancels the stream the moment the cap is exceeded so
 * the oversized body is never fully buffered.
 * @param response - the live response whose body is read
 * @param maxSize - the maximum accepted body size in bytes
 * @returns The decoded text, or null when the body exceeded `maxSize`
 * @throws when the body stream itself fails (caller decides the fallback)
 */
export async function readTextCapped(response: Response, maxSize: number,): Promise<string | null> {
  maxSize = normalizeMaxSize(maxSize,);
  const body = response.body;
  if (!body) { return ""; }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  for (;;) {
    const { done, value, } = await reader.read();
    if (done) { break; }
    total += value.byteLength;
    if (total > maxSize) {
      try {
        await reader.cancel("response body exceeded maxSize",);
      } catch {
        // Cancel is best-effort: the size error below is what matters.
      }

      return null;
    }

    text += decoder.decode(value, { stream: true, },);
  }

  text += decoder.decode();
  return text;
}
