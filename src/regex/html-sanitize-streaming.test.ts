// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  createStreamingSanitizer,
  DANGEROUS_TAGS,
  ON_EVENT_DOUBLE,
  ON_EVENT_SINGLE,
  ON_EVENT_UNQUOTED,
  sanitizeHtml,
  stripScriptTags,
  stripUnsafeUrlAttributes,
} from "./html-sanitize";
import { sanitizeFinalHtml, } from "./html-sanitize-streaming";

/**
 * Streaming sanitizer — holds back a dangerous tag split across two
 * chunks (e.g. `<script>alert(1)` in chunk N, `</script>` in chunk N+1)
 * so the standard sanitizeHtml pipeline doesn't ship the unsanitized
 * payload to the SSE buffer between chunks.
 *
 * Regression coverage for BUG-redos-in-html-sanitize-script-tag-pattern-
 * chunk-boundary-san.
 */
describe("createStreamingSanitizer", () => {
  // Helper: a "single-shot" sanitizer mirrors the previous per-chunk
  // sanitizeHtml call so we can contrast the two behaviors in regression
  // tests. The bug was that the per-chunk call left the dangerous tail
  // (chunk N's `<script>alert(1)` without the closing tag) in the
  // emitted bubble until chunk N+1 arrived — by which point the prior
  // bubble had already shipped the unsanitized payload to the SSE buffer
  // and (via DOMPurify fail-safe or naive replay) into the DOM.
  const perChunkSanitize = (html: string,) =>
    stripUnsafeUrlAttributes(
      stripScriptTags(html,)
        .replaceAll(ON_EVENT_DOUBLE, "",)
        .replaceAll(ON_EVENT_SINGLE, "",)
        .replaceAll(ON_EVENT_UNQUOTED, "",)
        .replaceAll(DANGEROUS_TAGS, "",),
    );

  test("emits empty for empty input", () => {
    const sanitize = createStreamingSanitizer();
    expect(sanitize("",),).toBe("",);
  });

  test("passes safe content through unchanged", () => {
    const sanitize = createStreamingSanitizer();
    expect(sanitize("<p>Hello world</p>",),).toBe("<p>Hello world</p>",);
  });

  test("monotonic growth across safe chunks", () => {
    const sanitize = createStreamingSanitizer();
    expect(sanitize("<p>Hello",),).toBe("<p>Hello",);
    expect(sanitize("<p>Hello world",),).toBe("<p>Hello world",);
    expect(sanitize("<p>Hello world!</p>",),).toBe("<p>Hello world!</p>",);
  });

  test("holds back unclosed-tag tail until next chunk closes boundary", () => {
    // The exact XSS vector from BUG-redos-in-html-sanitize-script-tag-
    // pattern-chunk-boundary-san: chunk 1 ends mid-`<script>` tag, chunk 2
    // supplies the closing tag plus the trailing content. Without the
    // streaming sanitizer the per-chunk pipeline emits chunk 1's raw
    // `<script>alert(1)` to the SSE buffer — DOMPurify strips it client
    // side, but defense-in-depth at the server must also hold it back.
    const sanitize = createStreamingSanitizer();
    // Chunk 1: dangerous opener is still open in the sanitized output.
    const emit1 = sanitize("<p>safe</p><script>alert(1)",);
    // Held-back tail must NOT include `<script` or `alert(1)`.
    expect(emit1,).toBe("<p>safe</p>",);
    expect(emit1,).not.toContain("<script",);
    expect(emit1,).not.toContain("alert(1)",);
    // Chunk 2 closes the script tag and adds trailing content. The
    // sanitizer returns the full cumulative safe content (caller emits
    // the bubble body from this; client replaces prior bubble).
    const emit2 = sanitize("<p>safe</p><script>alert(1)</script>hello",);
    expect(emit2,).toBe("<p>safe</p>hello",);
  });

  test("per-chunk pipeline also holds back unclosed script content", () => {
    // Regression pin: the improved stripScriptTags keeps an unclosed
    // `<script>` opener and its content out of chunk output even without
    // the streaming sanitizer's cross-chunk accumulation.
    const chunk1Html = "<p>safe</p><script>alert(1)";
    const out = perChunkSanitize(chunk1Html,);
    expect(out,).not.toContain("<script",);
    expect(out,).not.toContain("alert(1)",);
  });

  test("handles multiple unclosed tags across chunks", () => {
    const sanitize = createStreamingSanitizer();
    // First chunk: opens `<p>` and `<img>` with a stripped `onerror`
    // (harmless — neither is a paired dangerous tag).
    const emit1 = sanitize('<p>a<img src="x" onerror=alert(1)',);
    // Nothing dangerous is open in the sanitized output; full content
    // is safe to emit.
    expect(emit1,).toBe('<p>a<img src="x" ',);
    expect(emit1,).not.toContain("onerror",);
    // Second chunk: still no dangerous opener, just an unclosed `<b>`
    // (also harmless). Full sanitized content is safe to emit.
    const emit2 = sanitize('<p>a<img src="x" onerror=alert(1)><b>bold',);
    expect(emit2,).toBe('<p>a<img src="x" ><b>bold',);
    // Third chunk closes the `<b>` — full content safe.
    const emit3 = sanitize('<p>a<img src="x" onerror=alert(1)><b>bold</b>',);
    expect(emit3,).toBe('<p>a<img src="x" ><b>bold</b>',);
  });

  test("emits full sanitized content when no `<` is present", () => {
    const sanitize = createStreamingSanitizer();
    expect(sanitize("hello",),).toBe("hello",);
    expect(sanitize("hello world",),).toBe("hello world",);
    expect(sanitize("hello world!",),).toBe("hello world!",);
  });

  test("survives a caller-side reset (accumulated shorter than emittedEnd)", () => {
    const sanitize = createStreamingSanitizer();
    sanitize("<p>keep this content here</p>",);
    // Caller drops the prior buffer and starts fresh with shorter input.
    // The sanitizer must not throw on `slice(emittedEnd)` where emittedEnd
    // exceeds the new input length.
    expect(sanitize("<p>fresh",),).toBe("<p>fresh",);
  });

  test("holds a partial non-script dangerous tag until the chunk closes it", () => {
    // Unclosed non-script paired tags (`iframe`) are a known streaming gap;
    // a half-arrived opener must not ship, and the settled stream must match
    // one-shot sanitizeHtml on the whole accumulated string.
    const sanitize = createStreamingSanitizer();
    const partial = "<p>safe</p><ifra";
    const unclosed = '<p>safe</p><iframe src="x">body';
    const whole = '<p>safe</p><iframe src="x">body</iframe>done';
    expect(sanitize(partial,),).toBe("<p>safe</p>",);
    const held = sanitize(unclosed,);
    expect(held,).not.toContain("iframe",);
    expect(held,).toBe(sanitizeHtml(unclosed,),);
    expect(sanitize(whole,),).toBe(sanitizeHtml(whole,),);
  });

  test("a `</style >` whitespace closer settles the chunk boundary", () => {
    const sanitize = createStreamingSanitizer();
    const partial = "<p>a</p><sty";
    const unclosed = "<p>a</p><style>.x{color:red}";
    const whole = "<p>a</p><style>.x{color:red}</style >tail";
    expect(sanitize(partial,),).toBe("<p>a</p>",);
    expect(sanitize(unclosed,),).toBe(sanitizeHtml(unclosed,),);
    const out = sanitize(whole,);
    expect(out,).toBe(sanitizeHtml(whole,),);
    expect(out,).not.toContain("<style",);
    expect(out,).toContain("tail",);
  });

  test("streaming sanitizer completes in linear time on adversarial input", () => {
    // Many `<script` prefixes with no closing tag should not backtrack
    // exponentially. The per-chunk `stripScriptTags` is already linear
    // (verified by the `handles many unterminated <script prefixes`
    // test), and the streaming sanitizer's tracker must stay linear too.
    const sanitize = createStreamingSanitizer();
    const input = "<script".repeat(40_000,);
    const start = performance.now();
    const emit = sanitize(input,);
    const elapsed = performance.now() - start;
    expect(elapsed,).toBeLessThan(200,);
    // The first `<script` is held back because it's potentially the
    // start of a dangerous tag whose close hasn't arrived yet, so the
    // emitted content is empty.
    expect(emit,).toBe("",);
  });
});

describe("createStreamingSanitizer - in-flight URL attributes", () => {
  const URL_SPLIT_VECTORS = [
    '<a href="javascript:alert(1)">x</a>',
    "<a href='javascript:alert(1)'>x</a>",
    "<a href=javascript:alert(1)>x</a>",
    '<img src="vbscript:msgbox(1)">',
    '<a xml:base="javascript:alert(1)">x</a>',
    '<a xlink:href="javascript:alert(1)">x</a>',
    "<a xlink:href='javascript:alert(1)'>x</a>",
    '<a xlink:href="&#106;avascript:alert(1)">x</a>',
  ];

  test("holds a partial URL attribute value at every split point", () => {
    for (const input of URL_SPLIT_VECTORS) {
      const match = /(?:[\w.-]+:)?(?:href|src|base)\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+)/i.exec(input,);
      if (match === null) { throw new Error(`no URL attribute in ${input}`,); }
      const full = match[0];
      const value = match[1];
      if (value === undefined) { throw new Error(`no URL value in ${input}`,); }
      const quoted = value.startsWith('"',) || value.startsWith("'",);
      const valueStart = match.index + full.length - value.length + (quoted ? 1 : 0);
      // Stop before the closing quote / `>`: those terminate the value.
      const valueEnd = valueStart + value.length - (quoted ? 2 : 0);
      for (let cut = valueStart; cut <= valueEnd; cut++) {
        const sanitize = createStreamingSanitizer();
        const partial = sanitize(input.slice(0, cut,),);
        if (quoted) {
          // Nothing of the tag may ship while a quoted URL value is open.
          expect(partial, `input=${input} cut=${cut}`,).toBe("",);
        } else {
          // An unquoted dangerous value is stripped whole once recognizable,
          // so the safe remainder of the tag may ship - but never the scheme.
          expect(partial,).not.toMatch(/(?:javascript|vbscript)/i,);
        }

        // The settled stream matches the one-shot verdict.
        expect(sanitize(input,),).toBe(sanitizeHtml(input,),);
      }
    }
  });

  test("holds the exact xlink:href javascript: intermediate", () => {
    const sanitize = createStreamingSanitizer();
    expect(sanitize('<a xlink:href="javascript:alert(1)',),).toBe("",);
    expect(sanitize('<a xlink:href="javascript:alert(1)">x</a>',),).toBe("<a >x</a>",);
  });

  test("inert incomplete attributes still flow", () => {
    const sanitize = createStreamingSanitizer();
    expect(sanitize('<p>a<span title="hello',),).toBe('<p>a<span title="hello',);
    const complete = '<p>a<span title="hello">b</span>';
    expect(sanitize(complete,),).toBe(complete,);
  });

  test("releases a provably-safe quoted URL prefix early", () => {
    const sanitize = createStreamingSanitizer();
    expect(sanitize('<p>a</p><a href="https://exa',),).toBe('<p>a</p><a href="https://exa',);
    expect(sanitize('<p>a</p><a xlink:href="https://exa',),).toBe('<p>a</p><a xlink:href="https://exa',);
    expect(sanitize('<p>a</p><img src="/static/x',),).toBe('<p>a</p><img src="/static/x',);
  });

  test("keeps holding a quoted URL prefix that could still become a script URL", () => {
    const COULD_BECOME_DANGEROUS = [
      "",
      " ",
      "\u0001",
      "j",
      "java",
      "javascript:",
      "&#106",
      "&#106;",
      "&Tab",
      "&Tab;j",
    ];

    for (const value of COULD_BECOME_DANGEROUS) {
      const sanitize = createStreamingSanitizer();
      expect(sanitize(`<a href="${value}`,), `value=${value}`,).toBe("",);
    }
  });

  test("never releases a partial event-handler value", () => {
    const sanitize = createStreamingSanitizer();
    expect(sanitize('<div onclick="x',),).toBe("",);
    expect(sanitize("<div onclick='x",),).toBe("",);
    expect(sanitize("<div onclick=x",),).not.toContain("onclick",);
  });
});

describe("createStreamingSanitizer - markup quotes", () => {
  test("does not treat a quote inside CDATA as an attribute delimiter", () => {
    const sanitize = createStreamingSanitizer();
    const open = '<![CDATA[ href="x';
    expect(sanitize(open,),).toBe(open,);
    const done = '<![CDATA[ href="x ]]>tail';
    expect(sanitize(done,),).toBe(done,);
  });

  test("does not treat a quote inside a processing instruction as an attribute delimiter", () => {
    const sanitize = createStreamingSanitizer();
    const open = '<?xml href="x';
    expect(sanitize(open,),).toBe(open,);
    const done = '<?xml href="x ?>tail';
    expect(sanitize(done,),).toBe(done,);
  });

  test("keeps comment semantics: quotes inside an unterminated comment are content", () => {
    const sanitize = createStreamingSanitizer();
    const open = '<!-- href="x';
    expect(sanitize(open,),).toBe(open,);
    const done = '<!-- href="x -->tail';
    expect(sanitize(done,),).toBe(done,);
  });
});

describe("sanitizeFinalHtml", () => {
  test("drops an unterminated tag with a pending dangerous attribute", () => {
    expect(sanitizeFinalHtml("<img src=x onerror=alert(1)",),).toBe("",);
  });

  test("keeps an unterminated tag with only inert attributes", () => {
    expect(sanitizeFinalHtml('<p>a<span title="hello',),).toBe('<p>a<span title="hello',);
  });

  test("drops an unterminated quoted URL prefix", () => {
    expect(sanitizeFinalHtml('<a href="https://exa',),).toBe("",);
  });
});

describe("unterminated dangerous void tags", () => {
  // base/link/meta are stripped by DANGEROUS_TAGS only once they have a `>`.
  // If a prefix is released, the bubble wrapper after the content supplies
  // the `>` (and, for quoted values, the closing quote), completing the tag
  // into the live element - e.g. a meta refresh that navigates the page.
  const VOID_TAILS = [
    "<meta http-equiv=refresh content=0;url=https://evil.example",
    '<meta http-equiv="refresh" content="0;url=https://evil.example',
    '<meta content="0;url=https://evil.example" http-equiv="refresh',
    "<meta http-equiv=refresh",
    "<meta charset=utf-8",
    "<base href=https://evil.example",
    '<base href="https://evil.example',
    '<link rel=stylesheet href="https://evil.example/x.css',
  ];

  test("streaming holds an unterminated base/link/meta until it settles", () => {
    for (const tail of VOID_TAILS) {
      const sanitize = createStreamingSanitizer();
      expect(sanitize(`<p>a</p>${tail}`,), `tail=${tail}`,).toBe("<p>a</p>",);
    }
  });

  test("streaming never emits a meta refresh at any chunk split", () => {
    const input = '<p>ok</p><meta http-equiv="refresh" content="0;url=https://evil.example">tail';
    const sanitize = createStreamingSanitizer();
    for (let cut = 1; cut <= input.length; cut++) {
      expect(sanitize(input.slice(0, cut,),), `cut=${cut}`,).not.toContain("<meta",);
    }

    expect(sanitize(input,),).toBe(sanitizeHtml(input,),);
  });

  test("final flush drops an unterminated base/link/meta", () => {
    for (const tail of VOID_TAILS) {
      expect(sanitizeFinalHtml(`<p>a</p>${tail}`,), `tail=${tail}`,).toBe("<p>a</p>",);
    }
  });

  /** Count `tag` elements in `html` with Bun's spec-compliant HTML parser. */
  async function countElements(html: string, tag: string,): Promise<number> {
    let count = 0;
    const rewriter = new HTMLRewriter().on(tag, {
      element() {
        count++;
      },
    },);

    await rewriter.transform(new Response(html,),).text();
    return count;
  }

  test("the bubble wrapper would complete an unterminated meta prefix into a live meta", async () => {
    // Models the final bubble suffix after the content: `</div>` plus the
    // actions markup whose quote closes an open attribute value. The oracle
    // is Bun's HTML parser, so the completion is real browser semantics, not
    // string inspection.
    const wrapperSuffix = '</div><div class="actions">';
    for (
      const tail of [
        "<meta http-equiv=refresh content=0;url=https://evil.example",
        '<meta content="0;url=https://evil.example',
      ]
    ) {
      expect(await countElements(tail + wrapperSuffix, "meta",), `tail=${tail}`,).toBe(1,);
      expect(await countElements(sanitizeFinalHtml(tail,) + wrapperSuffix, "meta",), `tail=${tail}`,)
        .toBe(0,);
    }
  });
});
