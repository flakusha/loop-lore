// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * OSC 52 clipboard writer. Terminal clipboard support varies, so failures are
 * returned to the caller for visible feedback instead of silently dropped.
 */

/** Upper bound on UTF-8 bytes sent in one OSC 52 sequence (terminal limits). */
export const MAX_CLIPBOARD_BYTES = 64 * 1024;

/** Injectable sink for the escape sequence; defaults to `process.stdout.write`. */
export type ClipboardWriter = (data: string,) => unknown;

/** Outcome of a clipboard write. */
export type ClipboardResult = { ok: true; bytes: number } | { ok: false; error: string };

/**
 * Encode `text` as an OSC 52 set-clipboard sequence for the primary selection.
 * Base64 keeps arbitrary UTF-8 and terminal control bytes out of the escape.
 * @param text - clipboard text
 * @returns the raw OSC 52 sequence
 */
export function osc52Sequence(text: string,): string {
  return `\x1b]52;c;${Buffer.from(text, "utf8",).toString("base64",)}\x07`;
}

/**
 * Write `text` to the terminal clipboard via OSC 52.
 * @param text - clipboard text
 * @param writer - sink for the sequence (injectable for tests)
 * @returns success with UTF-8 byte count, or a clear failure result
 */
export function writeClipboard(text: string, writer?: ClipboardWriter,): ClipboardResult {
  const bytes = Buffer.byteLength(text, "utf8",);
  if (bytes > MAX_CLIPBOARD_BYTES) {
    return {
      ok: false,
      error: `Clipboard payload too large (${bytes} bytes > ${MAX_CLIPBOARD_BYTES})`,
    };
  }

  const sink = writer ?? ((data: string,) => process.stdout.write(data,));
  try {
    sink(osc52Sequence(text,),);
    return { ok: true, bytes, };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error,),
    };
  }
}
