// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Streaming HTML sanitizer — buffers across input chunks so a dangerous
 * tag split across two chunks (e.g. `<script>alert(1)` in chunk N and
 * `</script>` in chunk N+1) cannot slip through the standard
 * `sanitizeHtml` pipeline (which only strips a script tag once both
 * `<script>` and `</script>` have appeared in the same input).
 *
 * The sanitizer is stateful: callers create one per stream and feed it
 * the FULL accumulated rendered HTML on every chunk. The function
 * returns the cumulative-safe prefix — everything up to (but not
 * including) the leftmost unclosed paired dangerous opener. Anything
 * from that opener onward is held back until the next chunk closes
 * the boundary.
 *
 * BUG-redos-in-html-sanitize-script-tag-pattern-chunk-boundary-san:
 * the previous per-chunk `sanitizeHtml()` applied in `renderStreamMessage`
 * let a `<script>...</script>` split across SSE chunks pass through
 * unsanitized. This streaming sanitizer closes that gap.
 *
 * Self-closing dangerous tags (`<base href="...">`, `<embed ... />`)
 * are handled atomically by `DANGEROUS_TAGS` in the standard pipeline
 * and don't need streaming tracking.
 *
 * @module regex/html-sanitize-streaming
 */

import { sanitizeHtml, } from "./html-sanitize-core";

/**
 * Names of paired dangerous HTML tags whose contents could execute or
 * render unsafe resources if the closing tag hasn't arrived yet.
 */
const DANGEROUS_PAIRED_TAG_NAMES = [
  "script",
  "iframe",
  "object",
  "embed",
  "style",
  "form",
  "button",
  "svg",
  "math",
] as const;

const DANGEROUS_PAIRED_TAG_SET: ReadonlySet<string> = new Set(DANGEROUS_PAIRED_TAG_NAMES,);

/**
 * Find the leftmost position in `html` (from `fromIndex`) where a
 * paired dangerous tag is still open — i.e. a `<name>` (or `<name `)
 * has appeared but no matching `</name>` has been seen yet. Returns
 * `html.length` if no dangerous tag is unclosed in the scan window.
 *
 * Performs a single left-to-right character scan. Linear in
 * `html.length`. Safe on adversarial input like `"<script".repeat(40_000)`
 * (no `>`) — each iteration advances the cursor, so the scan visits each
 * char a constant number of times.
 *
 * The function is case-insensitive on tag names. A dangerous opener
 * without a `>` (chunk split mid-tag) is treated as still open —
 * that's exactly the XSS boundary case. Symmetrically, an incomplete
 * closer (`</script` with no `>` yet) is not treated as closing
 * anything until its `>` arrives. The same applies to a tag whose NAME
 * is still incomplete at end-of-input but could complete into a
 * dangerous tag in the next chunk (`<scr` + `ipt>` → `<script>`, or a
 * bare trailing `<`): holding from that `<` guarantees the scan
 * restarts at it once the boundary text arrives, instead of never
 * re-reading an already-emitted prefix.
 *
 * Non-dangerous tags advance past their NAME only — a `<` inside the
 * attribute region is re-examined as a potential dangerous opener.
 * That mirrors `stripScriptTags`, which matches `<script` anywhere in
 * the string (quotes and tag context notwithstanding), so the tracker
 * never skips a position the sanitizer itself would have matched.
 * @param html Full accumulated HTML to scan.
 * @param fromIndex Index to start scanning from.
 * @returns Index of the leftmost unclosed dangerous opener, or html.length if none.
 */
function findEarliestUnclosedDangerousOpen(html: string, fromIndex: number,): number {
  const lower = html.toLowerCase();
  const open = new Set<string>();
  let leftmostOpen = lower.length;
  let i = fromIndex;
  const n = lower.length;
  const isTagNameChar = (c: string | undefined,): boolean => c !== undefined && /[\w-]/.test(c,);
  while (i < n) {
    if (lower[i] !== "<") {
      i++;
      continue;
    }

    const lt = i;
    if (i + 1 < n && lower[i + 1] === "/") {
      // Closing tag `</name>`. Find `>` linearly.
      let gt = -1;
      for (let k = i + 2; k < n; k++) {
        if (lower[k] === ">") {
          gt = k;
          break;
        }
      }

      if (gt === -1) {
        // Incomplete closer at end-of-input (`</script` with no `>`
        // yet) has not actually closed anything: a matching open tag
        // must stay held. Orphan partial closers are inert text.
        i = n;
        continue;
      }

      const name = lower.slice(i + 2, gt,).trim();
      open.delete(name,);
      i = gt + 1;
      continue;
    }

    // Open tag: read name (stop at whitespace, `>`, `/`, `<`, or end).
    let nameEndIdx = lt + 1;
    while (nameEndIdx < n && isTagNameChar(lower[nameEndIdx],)) { nameEndIdx++; }
    const name = lower.slice(lt + 1, nameEndIdx,);
    if (DANGEROUS_PAIRED_TAG_SET.has(name,)) {
      // Dangerous open tag. Record `lt` as the leftmost open position
      // (no earlier open dangerous tag exists because we scan left-to-
      // right), then advance past the tag name. If a matching
      // `</name>` arrives we close the tag and clear it from the open
      // set; if another dangerous opener arrives, `leftmostOpen` stays
      // pinned to the first one.
      if (lt < leftmostOpen) { leftmostOpen = lt; }
      open.add(name,);
      i = nameEndIdx;
      continue;
    }

    if (nameEndIdx === n && DANGEROUS_PAIRED_TAG_NAMES.some((d,) => d.startsWith(name,))) {
      // The tag name is still arriving across the chunk boundary: a
      // partial name that could complete into a dangerous tag in the
      // next chunk (`<scr` + `ipt>` → `<script>`, or a bare trailing
      // `<`). Hold from here so the rescan restarts at this exact `<`
      // once the boundary text lands — otherwise the completed opener
      // would sit BEFORE `emittedEnd` and never be re-read.
      if (lt < leftmostOpen) { leftmostOpen = lt; }
      open.add(name,);
      i = n;
      continue;
    }

    // Non-dangerous tag with a committed name — advance past the NAME
    // only. Any `<` in the attribute region is re-examined by the outer
    // loop as a potential dangerous opener.
    i = nameEndIdx;
  }

  // If any dangerous tag is still open at end-of-input, the suffix is
  // potentially inside it. Return leftmostOpen as the safe boundary.
  return open.size === 0 ? lower.length : leftmostOpen;
}

/** Attribute name whose value the browser parses as a URL, including the
 *  namespaced forms (`xlink:href`, `xml:base`). Anchored, so `data-href` is
 *  not a URL attribute. */
const URL_ATTR_NAME = /^(?:[\w.-]+:)?(?:href|src|base)$/i;

/** Attribute name the browser parses as an inline event handler. */
const EVENT_HANDLER_NAME = /^(?:[\w.-]+:)?on\w+$/i;

/**
 * Start index of the leftmost tag that is still unterminated at end-of-input
 * and whose pending attribute could grow into a dangerous value, or
 * `html.length` when no such tag is pending.
 *
 * An unterminated tag has no `>` outside a quoted value (a comment closes on
 * `-->` instead). A pending attribute is unsafe while a quoted value is open
 * on a URL-bearing (`href`/`src`/`base`, namespaced forms included) or
 * event-handler attribute, or while an unquoted URL-bearing value is in
 * progress. Inert pending attributes (e.g. `title="…`) are released so
 * ordinary prose like `x < y` keeps flowing; the caller's final render
 * flushes anything still held.
 * @param html Sanitized accumulated HTML.
 * @returns Index of the pending tag's `<`, or `html.length`.
 */
function findEarliestUnsafePartialTag(html: string,): number {
  let tagStart = -1;
  let isComment = false;
  let quote = "";
  let pendingName = "";
  let attrStart = 0;
  let equalsName = "";
  let valueStarted = false;

  for (let i = 0; i < html.length; i++) {
    const c = html.charAt(i,);

    if (tagStart === -1) {
      if (c === "<") {
        tagStart = i;
        isComment = html.startsWith("<!--", i,);
        quote = "";
        pendingName = "";
        attrStart = i + 1;
        equalsName = "";
        valueStarted = false;
      }

      continue;
    }

    if (isComment) {
      // A comment closes on `-->`; `>` and quotes inside it are content.
      if (c === ">" && html[i - 1] === "-" && html[i - 2] === "-") { tagStart = -1; }
      continue;
    }

    if (quote !== "") {
      if (c === quote) {
        quote = "";
        attrStart = i + 1;
        equalsName = "";
        valueStarted = false;
      }

      continue;
    }

    if (c === ">") {
      tagStart = -1;
    } else if (c === '"' || c === "'") {
      quote = c;
      pendingName = valueStarted ? equalsName : html.slice(attrStart, i,).trim();
    } else if (c === "=") {
      equalsName = html.slice(attrStart, i,).trim();
      attrStart = i + 1;
      valueStarted = true;
    } else if (/\s/.test(c,)) {
      attrStart = i + 1;
    }
  }

  if (tagStart === -1) { return html.length; }
  let pending = pendingName;
  if (quote === "") { pending = valueStarted ? equalsName : ""; }
  return URL_ATTR_NAME.test(pending,) || EVENT_HANDLER_NAME.test(pending,) ? tagStart : html.length;
}

/**
 * Build a stateful HTML sanitizer that buffers across input chunks.
 *
 * Each call receives the FULL accumulated rendered HTML. The sanitizer
 * runs the standard sanitize pipeline, identifies the leftmost unclosed
 * paired dangerous tag, and returns the full sanitized prefix up to
 * (but not including) that tag — i.e. everything provably safe to emit
 * right now. Anything from the leftmost unclosed dangerous opener
 * onward is held back until the next chunk closes the boundary.
 *
 * @returns A function that consumes the full accumulated rendered HTML
 *   and returns the safe cumulative prefix.
 */
export function createStreamingSanitizer(): (accumulated: string,) => string {
  let emittedEnd = 0;
  return (accumulated: string,) => {
    const sanitized = sanitizeHtml(accumulated,);
    if (emittedEnd > sanitized.length) {
      // Caller rewound/reset the buffer (e.g. abort + restart); start fresh.
      emittedEnd = 0;
    }

    // Hold at the leftmost of: an unclosed dangerous tag, or an
    // unterminated tag whose pending attribute could still become a
    // dangerous value. The partial-tag scan starts at 0 so it knows when
    // `emittedEnd` sits inside a tag; it may therefore rewind, which the
    // caller's bubble replacement tolerates.
    const heldFrom = Math.min(
      findEarliestUnclosedDangerousOpen(sanitized, emittedEnd,),
      findEarliestUnsafePartialTag(sanitized,),
    );

    emittedEnd = heldFrom;
    return sanitized.slice(0, heldFrom,);
  };
}
