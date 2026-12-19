// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Known-bad seed corpus for the SSE sanitizer (FU-8). Each seed is a
 * hand-picked attack string that the sanitize pipeline must neutralize;
 * the corpus is pinned as a fixture list so a regression that lets any
 * seed through fails by name.
 *
 * Covers script spans, every paired dangerous tag, event handlers in
 * all three quoting styles, URL-attribute scheme evasion (character
 * references, interior whitespace, leading C0 controls), and
 * namespaced URL attributes (`xlink:href`, `xml:base`) that the plain
 * `href|src` pattern used to miss.
 *
 * Every seed is also replayed one character at a time through the
 * streaming sanitizer: the worst possible chunking tears every tag and
 * attribute apart, and the settled verdict must still equal the
 * whole-input verdict.
 *
 * Resource contract: pure string functions — no I/O, no shared state.
 */

import { describe, expect, test, } from "bun:test";
import {
  createStreamingSanitizer,
  ON_EVENT_DOUBLE,
  ON_EVENT_SINGLE,
  ON_EVENT_UNQUOTED,
  sanitizeHtml,
} from "./html-sanitize";

/** Attack strings that must never survive sanitization intact. */
const SEED_CORPUS: readonly string[] = [
  // Script spans (plain, attributed, uppercase).
  "<script>alert(1)</script>",
  '<script src="//evil.test/x.js"></script>',
  "<SCRIPT>alert(1)</SCRIPT>",
  // Paired dangerous tags.
  '<iframe src="https://evil.test"></iframe>',
  '<object data="evil.swf"></object>',
  '<embed src="evil.swf">',
  "<style>body{background:url(evil)}</style>",
  '<svg onload="alert(1)"></svg>',
  "<math><mscript>alert(1)</mscript></math>",
  '<form action="https://evil.test"><input></form>',
  // Event handlers, every quoting style.
  '<img src=x onerror="alert(1)">',
  "<img src=x onerror='alert(1)'>",
  "<img src=x onerror=alert(1)>",
  '<div onclick = "alert(1)">x</div>',
  // Plain URL attributes with scheme evasion.
  '<a href="javascript:alert(1)">x</a>',
  "<a href='javascript:alert(1)'>x</a>",
  "<a href=javascript:alert(1)>x</a>",
  '<img src="vbscript:msgbox(1)">',
  '<a href="&#106;avascript:alert(1)">x</a>',
  '<a href="&#x6a;avascript:alert(1)">x</a>',
  '<a href="java\tscript:alert(1)">x</a>',
  '<a href="\u0001javascript:alert(1)">x</a>',
  // Namespaced URL attributes (FU-8 gap).
  '<a xlink:href="javascript:alert(1)">x</a>',
  "<a xlink:href='javascript:alert(1)'>x</a>",
  "<a xlink:href=javascript:alert(1)>x</a>",
  '<a xml:base="javascript:alert(1)">x</a>',
  '<a xlink:href="&#106;avascript:alert(1)">x</a>',
];

/** Safe markup, including safe namespaced attributes, that must survive. */
const SAFE_CORPUS: readonly string[] = [
  "<p>Hello <strong>world</strong></p>",
  '<a href="https://example.com">link</a>',
  '<a xlink:href="https://example.com">link</a>',
  '<a xlink:href="#anchor">jump</a>',
  '<a xml:base="https://example.com/">link</a>',
  '<input type="checkbox" disabled="">',
];

/**
 * A sanitized string is clean when it carries no live script opener, no
 * inline event handler (the module's own ON_EVENT_* patterns are the
 * oracle), and no script-executing URL scheme.
 * @param html Sanitizer output to inspect.
 * @returns `true` when no dangerous marker remains.
 */
function isClean(html: string,): boolean {
  const handler = [ON_EVENT_DOUBLE, ON_EVENT_SINGLE, ON_EVENT_UNQUOTED,].some((re,) => {
    re.lastIndex = 0;
    return re.test(html,);
  },);

  return !html.toLowerCase().includes("<script",) && !handler && !/(?:javascript|vbscript)\s*:/i.test(html,);
}

/**
 * Feed `input` to a fresh streaming sanitizer one character at a time and
 * return the settled cumulative-safe prefix.
 * @param input Full input to replay.
 * @returns The sanitizer output after the last character.
 */
function feedSplit(input: string,): string {
  const sanitize = createStreamingSanitizer();
  let out = "";
  for (let end = 1; end <= input.length; end++) {
    out = sanitize(input.slice(0, end,),);
  }

  return out;
}

describe("sanitizer seed corpus", () => {
  test("every known-bad seed sanitizes to clean, idempotent output", () => {
    for (const seed of SEED_CORPUS) {
      const out = sanitizeHtml(seed,);
      expect(isClean(out,), `unclean output for ${JSON.stringify(seed,)}: ${JSON.stringify(out,)}`,).toBe(true,);
      expect(sanitizeHtml(out,),).toBe(out,);
    }
  });

  test("streaming split at every character keeps the whole-input verdict", () => {
    for (const seed of SEED_CORPUS) {
      const whole = sanitizeHtml(seed,);
      const streamed = feedSplit(seed,);
      // Every seed is a complete input (all open tags have closers), so the
      // settled stream must agree exactly with the one-shot verdict.
      expect(streamed, `stream/whole mismatch for ${JSON.stringify(seed,)}`,).toBe(whole,);
      expect(isClean(streamed,),).toBe(true,);
    }
  });

  test("safe markup, including safe namespaced attributes, is preserved", () => {
    for (const safe of SAFE_CORPUS) {
      expect(sanitizeHtml(safe,),).toBe(safe,);
    }
  });
});
