<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: sanitizer seed corpus plus streaming/namespaced-attr gaps (FU-8)

**Status:** In Progress
**Status Note:** [2026-12-19] Code, tests and docs complete (`1eaa713d9`, `5fc9946ed`, residual-closeout lane); five sanitizer suites + stream-render: 117 pass / 0 fail. In Progress only for the landing full `bun run check` (verification owed).
**Priority:** medium
**Effort:** Medium
**Caveats:** security, verification owed

**Progress (2026-12-19, residual wave):** Implemented in `1eaa713d9` + `5fc9946ed`: (1) pinned known-bad/safe seed corpus replayed one character at a time (`src/regex/html-sanitize-seed-corpus.test.ts`); (2) `URL_ATTR` accepts an optional namespace prefix and `base`, so `xlink:href`/`xml:base` are stripped like plain URL attrs (direct tests in `html-sanitize.test.ts`); (3) chunked-vs-whole equivalence is property-tested for balanced input under arbitrary splits. `5fc9946ed` adds `findEarliestUnsafePartialTag`: the streaming sanitizer holds at the earliest unsafe partial tag (quoted/unquoted URL-bearing or event-handler attributes), with split-point tests pinning the dangerous intermediate to empty. Five sanitizer suites: **104 pass / 0 fail**. Residuals: the hold is conservative for provably-safe quoted URL prefixes; quotes inside CDATA/processing instructions are not special-cased; the final render emits `sanitizeHtml` verbatim, so a response ending mid-attribute can still show the truncated value in the final bubble; `docs/spec/regex-extraction.md` was not updated.
**Progress (2026-12-19, residual closeout):** Closed the documented residuals: (1) the final render now runs `sanitizeFinalHtml` (core pipeline + cut at an unterminated URL-bearing/event-handler tag), so a response ending mid-attribute cannot be completed by the bubble wrapper into a live `href`/`src`/`base` or event handler - regression tests cover plain and namespaced attributes, quoted/unquoted values and entity-encoded endings (`stream-render.test.ts`); (2) CDATA, processing instructions and declarations are treated as bogus comments ending at `>` so their quotes no longer over-hold, while comments keep `-->` semantics; (3) a quoted URL value is released early only when its normalized prefix can never become `javascript:`/`vbscript:`, always holding on a trailing incomplete character reference; event handlers are never released; (4) `docs/spec/regex-extraction.md` documents the pipeline (section 6). Remaining conservative behaviour (documented, not a gap): unquoted URL values hold until the attribute settles, and the final flush drops even provably-safe quoted URL prefixes.

**Summary:**

Close the FU-8 sanitizer gaps: add a seed corpus that exercises the sanitizer against known-bad inputs, and fix the streaming and namespaced-attribute gaps the corpus exposes (attributes split across chunks, namespaced attributes bypassing checks).

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (sanitizer seed corpus + streaming/namespaced-attr gaps, FU-8) citing FOLLOWUPS-research-1216.md S1.

**Acceptance Criteria:**

- [x] Seed corpus added: known-bad inputs (including streaming-split and namespaced-attribute cases) pinned as sanitizer fixtures (`html-sanitize-seed-corpus.test.ts`, replayed one character at a time)
- [x] Streaming gap fixed: sanitizer verdict identical whether input arrives whole or in chunks (property-tested for balanced input under arbitrary splits; partial-attribute hold-back in `5fc9946ed`)
- [x] Namespaced-attribute gap fixed: namespaced attributes checked with the same rules as plain attributes (`URL_ATTR` namespace prefix + `base`; direct tests)
- [x] Implementation complete (residuals closed; documented conservative behaviour: unquoted URL hold, final flush drops provably-safe quoted URL prefixes)
- [x] Tests passing (117 pass / 0 fail across five sanitizer suites + `stream-render.test.ts`; call-llm/post-store: 5 pass / 9 skip / 0 fail)
- [x] Documentation updated (`docs/spec/regex-extraction.md` section 6 HTML Sanitizer Pipeline + module doc comments)


**Progress (2026-12-19, residual follow-up):** Re-examined the two documented residuals against HTML tokenizer semantics; both stay conservative by decision (no code change). Unquoted URL values: an unquoted value ends at the first `>` - which the bubble wrapper supplies in its trailing `</div>` - so a released prefix would be completed into a live tag on the same render. A provably-safe URL only makes that harmless for ordinary `href`/`src` elements: `<base href=...>` changes the document base URL and `<link rel=stylesheet href=...>` loads a stylesheet for any URL, and the scanner tracks attributes, not tag names. Since everything after an unterminated tag's `<` renders as nothing, releasing an unquoted prefix also has no visible benefit. Final flush: a preserved quoted URL prefix stays open, and the wrapper after the content contains both a quote (the final actions markup) and a `>`, so the tag would complete into a live attribute (e.g. an anchor wrapping the actions button with a model-controlled `href`); the dropped region is an attribute-value fragment that never rendered as text, so dropping loses no visible content. Rationale recorded in `docs/spec/regex-extraction.md` section 6.

**Progress (2026-12-19, meta-refresh completion fix):** Closed the unterminated `<meta http-equiv=refresh ...` gap: `findEarliestUnsafePartialTag` now holds an unterminated `base`/`link`/`meta` tag (`DANGEROUS_VOID_TAG_NAMES` + `tagNameAt`, tag name read like the tokenizer) because `DANGEROUS_TAGS` strips those elements only once complete and the bubble wrapper supplies the finishing `>` (and, for quoted values, the closing quote). Regression tests cover plain/quoted/unquoted forms, attribute order, per-character chunk splits and the final flush, plus an `HTMLRewriter` parser-oracle test proving the raw prefix + wrapper suffix yields a live `meta` element while the sanitized prefix yields none. Sanitizer suites + stream-render: 126 pass / 0 fail; call-llm/post-store: 5 pass / 9 skip / 0 fail. Status stays In Progress for the landing full `bun run check`.

git issue: 75f16a3
