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

const RUNS = { numRuns: 200, seed: 20261024, };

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
