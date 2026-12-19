<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: sanitizer seed corpus plus streaming/namespaced-attr gaps (FU-8)

**Status:** In Progress
**Status Note:** [2026-12-19] Code and tests complete (`1eaa713d9`, `5fc9946ed`; 104 pass / 0 fail); In Progress only for the documentation AC (`docs/spec/regex-extraction.md` not updated).
**Priority:** medium
**Effort:** Medium
**Caveats:** security, verification owed

**Progress (2026-12-19, residual wave):** Implemented in `1eaa713d9` + `5fc9946ed`: (1) pinned known-bad/safe seed corpus replayed one character at a time (`src/regex/html-sanitize-seed-corpus.test.ts`); (2) `URL_ATTR` accepts an optional namespace prefix and `base`, so `xlink:href`/`xml:base` are stripped like plain URL attrs (direct tests in `html-sanitize.test.ts`); (3) chunked-vs-whole equivalence is property-tested for balanced input under arbitrary splits. `5fc9946ed` adds `findEarliestUnsafePartialTag`: the streaming sanitizer holds at the earliest unsafe partial tag (quoted/unquoted URL-bearing or event-handler attributes), with split-point tests pinning the dangerous intermediate to empty. Five sanitizer suites: **104 pass / 0 fail**. Residuals: the hold is conservative for provably-safe quoted URL prefixes; quotes inside CDATA/processing instructions are not special-cased; the final render emits `sanitizeHtml` verbatim, so a response ending mid-attribute can still show the truncated value in the final bubble; `docs/spec/regex-extraction.md` was not updated.

**Summary:**

Close the FU-8 sanitizer gaps: add a seed corpus that exercises the sanitizer against known-bad inputs, and fix the streaming and namespaced-attribute gaps the corpus exposes (attributes split across chunks, namespaced attributes bypassing checks).

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (sanitizer seed corpus + streaming/namespaced-attr gaps, FU-8) citing FOLLOWUPS-research-1216.md S1.

**Acceptance Criteria:**

- [x] Seed corpus added: known-bad inputs (including streaming-split and namespaced-attribute cases) pinned as sanitizer fixtures (`html-sanitize-seed-corpus.test.ts`, replayed one character at a time)
- [x] Streaming gap fixed: sanitizer verdict identical whether input arrives whole or in chunks (property-tested for balanced input under arbitrary splits; partial-attribute hold-back in `5fc9946ed`)
- [x] Namespaced-attribute gap fixed: namespaced attributes checked with the same rules as plain attributes (`URL_ATTR` namespace prefix + `base`; direct tests)
- [x] Implementation complete (residuals documented in Progress: conservative hold, CDATA/PI quotes, final mid-attribute render)
- [x] Tests passing (104 pass / 0 fail across five sanitizer suites)
- [ ] Documentation updated (`docs/spec/regex-extraction.md` not updated; module doc comments updated)


git issue: 75f16a3
