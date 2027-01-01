// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Delimiter utilities for prompt section wrapping.
 *
 * Design decision: nonce attributes are stored in the database for auditing
 * but STRIPPED before sending to the LLM. Instruction-tuned models are trained
 * on static HTML/XML (e.g., `<tag>content</tag>`) — nonce attributes are foreign
 * noise that wastes context tokens without improving model parsing.
 *
 * Injection protection: before wrapping, user-supplied content is escaped
 * per format so an attacker cannot inject section-closing delimiters.
 *
 * Session nonce: retained in the DB (`session_nonce` field) for audit trails
 * and future server-side validation hooks. Not sent to the LLM.
 *
 * ## Wrapper Formats
 *
 * | Format    | Output                              | Model compatibility              |
 * |-----------|-------------------------------------|----------------------------------|
 * | `xml`     | `<tag>\ncontent\n</tag>`            | Instruction-tuned (HTML/XML)     |
 * | `fence`   | ``` ``tag\ncontent\n``` ```         | Code-aware, non-XML future models|
 * | `sentinel`| `<<tag>>content<</tag>>`            | OpenAI-style guidance legacy     |
 */

import { toBase64, } from "../utils/base64";

/** */
export type WrapperFormat = "xml" | "fence" | "sentinel";

let _sessionNonce: string | null = null;

/**
 * @returns the (lazily-initialized) base64 session nonce for the current process.
 */
export function getSessionNonce(): string {
  if (!_sessionNonce) {
    const bytes = new Uint8Array(12,);
    crypto.getRandomValues(bytes,);
    _sessionNonce = toBase64(bytes,)
      .replace(/=+$/, "",)
      .slice(0, 12,);
  }

  return _sessionNonce;
}

/**
 * XML TEXT-NODE escaper — intentionally NOT the HTML canonical
 * (src/routes/views/escape-html.ts / Bun.escapeHTML): in XML text content the
 * quote characters are legal and MUST NOT be entity-encoded (assistant
 * protocol payloads round-trip through this), so only `& < >` are escaped.
 * @param content
 * @returns string
 */
export function escapeXml(content: string,): string {
  return content.replaceAll("&", "&amp;",).replaceAll("<", "&lt;",).replaceAll(">", "&gt;",);
}

/**
 * @param content
 * @returns void
 */
function escapeFence(content: string,): { escaped: string; fenceLen: number } {
  let maxBackticks = 0;
  const match = content.match(/`{3,}/g,);
  if (match) {
    for (const run of match) {
      if (run.length > maxBackticks) { maxBackticks = run.length; }
    }
  }

  const fenceLen = Math.max(3, maxBackticks + 1,);
  return { escaped: content, fenceLen, };
}

/**
 * @param content
 * @param tag
 * @returns void
 */
function escapeSentinel(content: string, tag: string,): string {
  // String needles: no RegExp metachar interpretation (kills the latent
  // SyntaxError on regex-active tags) and no per-call compile.
  return content
    .replaceAll(`<<${tag}>>`, `[${tag}]`,)
    .replaceAll(`<</${tag}>>`, `[/${tag}]`,);
}

/**
 * @param tag
 * @param content
 * @returns void
 */
function wrapXml(tag: string, content: string,): string {
  const safe = escapeXml(content,);
  return `<${tag}>\n${safe}\n</${tag}>`;
}

/**
 * @param tag - section tag name
 * @param content - section body
 * @returns the fence-wrapped section string (backticks + tag header).
 */
function wrapFence(tag: string, content: string,): string {
  const { escaped, fenceLen, } = escapeFence(content,);
  const fence = "`".repeat(fenceLen,);
  return `${fence}${tag}\n${escaped}\n${fence}`;
}

/**
 * @param tag - section tag name
 * @param content - section body
 * @returns the sentinel-wrapped section string (`<<tag>>…<</tag>>`).
 */
function wrapSentinel(tag: string, content: string,): string {
  const safe = escapeSentinel(content, tag,);
  return `<<${tag}>>\n${safe}\n<</${tag}>>`;
}

/**
 * Wrap a section's content with the given delimiter format.
 * Content is escaped per format to prevent delimiter injection.
 * @param tag     Section tag name (e.g. "lore", "memory_context")
 * @param content The section's textual content
 * @param format  Wrapper format — "xml" (default), "fence", or "sentinel"
 * @returns the wrapped content string.
 */
export function wrapContent(tag: string, content: string, format: WrapperFormat = "xml",): string {
  switch (format) {
    case "fence": {
      return wrapFence(tag, content,);
    }

    case "sentinel": {
      return wrapSentinel(tag, content,);
    }

    case "xml":
    default: {
      return wrapXml(tag, content,);
    }
  }
}

/**
 * Convenience alias — wraps content in XML tags. Kept for backward compatibility
 * with existing section builders. Calls wrapContent(tag, content, "xml").
 * @param tag - section tag name
 * @param content - section body
 * @returns the XML-wrapped section string.
 */
export function wrapSection(tag: string, content: string,): string {
  return wrapContent(tag, content, "xml",);
}
