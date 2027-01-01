// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Property suite for the SSE sanitize pipeline (fuzz-candidates #11).
 * Universal invariants over arbitrary strings: sanitizing never throws,
 * never grows the text, is IDEMPOTENT, and the output contains no script
 * openers (strip-to-fixpoint: reassembly from adjacent fragments is
 * re-stripped on the next pass — the former KNOWN RESIDUAL mXSS pins are
 * flipped). The module's own ON_EVENT_* patterns remain the oracle for
 * handler attributes; the browser sink's DOMPurify is still the primary
 * guard (html-sanitize-core.ts header).
 *
 * Resource contract: pure string functions — no I/O, no shared state.
 */

import { describe, expect, test, } from "bun:test";
import * as fc from "fast-check";
import {
  ON_EVENT_DOUBLE,
  ON_EVENT_SINGLE,
  ON_EVENT_UNQUOTED,
  sanitizeHtml,
} from "./html-sanitize-core";
import { createStreamingSanitizer, } from "./html-sanitize-streaming";

const RUNS = { numRuns: 200, seed: 20261024, };

/** Arbitrary chunk-boundary candidates; each is reduced modulo the input
 *  length, deduplicated, and the full input is always fed last. */
const CHUNK_CUTS = fc.array(fc.nat({ max: 80, },), { maxLength: 16, },);

/** Self-contained fragments: every dangerous tag is balanced, so the
 *  whole-input sanitization has no unclosed opener to hold back. */
const SETTLED_FRAGMENTS = [
  "hello ",
  "<p>text</p>",
  '<a href="javascript:alert(1)">link</a>',
  '<a href="https://example.com">ok</a>',
  "<script>alert(1)</script>",
  '<iframe src="x">body</iframe>',
  "<style>.x{color:red}</style>",
  '<svg onload="alert(1)"></svg>',
  '<img src=x onerror="alert(1)">',
  '<a xlink:href="javascript:alert(1)">x</a>',
  '<a xml:base="javascript:alert(1)">x</a>',
  "<math><mi>x</mi></math>",
  "<form><input></form>",
  "<button>click</button>",
  "<object data=x></object>",
  "<embed src=x />",
];

const settledInput = fc
  .array(fc.constantFrom(...SETTLED_FRAGMENTS,), { maxLength: 8, },)
  .map((parts,) => parts.join("",));

/**
 * Feed `input` to a fresh streaming sanitizer in the chunk order given by
 * `cuts` (deduplicated, ascending, full input last) and return the settled
 * cumulative-safe prefix.
 * @param input Full input to replay.
 * @param cuts Candidate chunk boundaries.
 * @returns The sanitizer output after the final chunk.
 */
function feedChunked(input: string, cuts: readonly number[],): string {
  const sanitize = createStreamingSanitizer();
  const boundaries = [...new Set(cuts.map((cut,) => cut % (input.length + 1)),),].sort((a, b,) => a - b);
  let at = 0;
  for (const boundary of boundaries) {
    at = Math.max(at, boundary,);
    sanitize(input.slice(0, at,),);
  }

  return sanitize(input,);
}

const hasScriptOpen = (html: string,): boolean => html.toLowerCase().includes("<script",);
const hasInlineHandler = (html: string,): boolean =>
  [ON_EVENT_DOUBLE, ON_EVENT_SINGLE, ON_EVENT_UNQUOTED,].some((re,) => {
    re.lastIndex = 0;
    return re.test(html,);
  },);

describe("sanitizeHtml — properties", () => {
  test("never throws for arbitrary input", async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 200, },), (x,) => {
        expect(() => sanitizeHtml(x,)).not.toThrow();
      },),
      RUNS,
    );
  });

  test("sanitizing never grows the text (every stage only removes)", async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 200, },), (x,) => {
        const once = sanitizeHtml(x,);
        expect(sanitizeHtml(once,).length,).toBeLessThanOrEqual(once.length,);
      },),
      RUNS,
    );
  });

  test("benign markup survives and the known vectors are stripped", () => {
    expect(sanitizeHtml("<p>safe</p>",),).toBe("<p>safe</p>",);
    const handlerStripped = sanitizeHtml("<img src=x onerror=alert(1)>",);
    expect(handlerStripped,).not.toContain("onerror",);
    expect(hasInlineHandler(handlerStripped,),).toBe(false,); // module's own ON_EVENT_* oracle
    expect(sanitizeHtml("<a href='javascript:alert(1)'>x</a>",),).not.toContain("javascript:",);
    expect(sanitizeHtml("<script>alert(1)</script>ok",),).toBe("ok",);
  });

  test("FIXPOINT (was KNOWN RESIDUAL): fragment reassembly is re-stripped; output is stable and script-free", () => {
    // The old single-pass pipeline assembled '<scr<style>ipt>alert(1)' into
    // a live '<script>' opener. Strip-to-fixpoint re-strips it.
    const assembled = sanitizeHtml("<scr<style>ipt>alert(1)",);
    expect(hasScriptOpen(assembled,),).toBe(false,);
    expect(sanitizeHtml(assembled,),).toBe(assembled,); // idempotent

    const nested = sanitizeHtml("<scr<script>x</script>ipt>alert(1)",);
    expect(hasScriptOpen(nested,),).toBe(false,);
    expect(sanitizeHtml(nested,),).toBe(nested,);
  });

  test("regression: deep fragment reassembly cannot outlive the pass budget", () => {
    // R-01: the removal pipeline can reassemble `<scr` + `ipt>` into a live
    // `<script>` opener over several passes. The pass budget is derived from
    // the input length so the fixpoint is always reached.
    const hostile = "<scr" + "<sty".repeat(9,) + "<style>" + "le>".repeat(9,) + "ipt>alert(1)</script>";
    const sanitized = sanitizeHtml(hostile,);
    expect(sanitized.toLowerCase(),).not.toContain("<script",);
    expect(sanitizeHtml(sanitized,),).toBe(sanitized,); // idempotent
  });

  test("regression: C0-prefixed and long numeric-reference hrefs are dropped", () => {
    // R-02: the browser URL parser trims the whole C0 range at both ends.
    // R-03: numeric references are not length-bounded, so `&#0000000106;`
    // decodes to `j` just like `&#106;`.
    for (
      const href of [
        '<a href="&#1;javascript:alert(1)">x</a>',
        '<a href="&#0000000106;avascript:alert(1)">x</a>',
        '<a href="\u0001javascript:alert(1)">x</a>',
        '<a href="&#x0b;javascript:alert(1)">x</a>',
      ]
    ) {
      const sanitized = sanitizeHtml(href,);
      expect(sanitized.toLowerCase(),).not.toContain("href=",);
      expect(sanitizeHtml(sanitized,),).toBe(sanitized,); // idempotent
    }
  });

  test("output is idempotent and script-free for arbitrary input", async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 200, },), (x,) => {
        const once = sanitizeHtml(x,);
        expect(sanitizeHtml(once,),).toBe(once,);
        expect(hasScriptOpen(once,),).toBe(false,);
      },),
      RUNS,
    );
  });

  test("streaming output is a prefix of the whole-input verdict, held only at a tag opener", () => {
    // The streaming sanitizer may hold back an unclosed dangerous opener, but
    // it must never emit content the whole-input pipeline would have dropped,
    // and the hold always starts at a `<`.
    fc.assert(
      fc.property(fc.string({ maxLength: 120, },), CHUNK_CUTS, (input, cuts,) => {
        const whole = sanitizeHtml(input,);
        const streamed = feedChunked(input, cuts,);
        expect(whole.startsWith(streamed,),).toBe(true,);
        if (streamed !== whole) { expect(whole[streamed.length],).toBe("<",); }
      },),
      RUNS,
    );
  });

  test("chunked verdict equals whole verdict for settled input", () => {
    // Balanced input has no unclosed dangerous opener, so arbitrary chunking
    // (including splits inside tags and attributes) must settle on exactly
    // the one-shot sanitized output.
    fc.assert(
      fc.property(settledInput, CHUNK_CUTS, (input, cuts,) => {
        expect(feedChunked(input, cuts,),).toBe(sanitizeHtml(input,),);
      },),
      RUNS,
    );
  });
});

describe("sanitizeHtml - adversarial encodings", () => {
  test("deep fragment nesting cannot exhaust the pass budget into a live script", () => {
    const nested = "<scr" + "<sty".repeat(9,) + "<style>" + "le>".repeat(9,) + "ipt>alert(1)</script>";
    const out = sanitizeHtml(nested,);
    expect(hasScriptOpen(out,),).toBe(false,);
    expect(sanitizeHtml(out,),).toBe(out,);
  });

  test("leading C0 controls cannot hide a javascript: scheme", () => {
    expect(sanitizeHtml('<a href="&#1;javascript:alert(1)">x</a>',),).not.toContain("href=",);
    expect(sanitizeHtml('<a href="\u0001javascript:alert(1)">x</a>',),).not.toContain("href=",);
  });

  test("over-long numeric references are fully decoded before scheme matching", () => {
    expect(sanitizeHtml('<a href="&#0000000106;avascript:alert(1)">x</a>',),).not.toContain("href=",);
    expect(sanitizeHtml('<a href="&#x0000006a;avascript:alert(1)">x</a>',),).not.toContain("href=",);
  });
});
