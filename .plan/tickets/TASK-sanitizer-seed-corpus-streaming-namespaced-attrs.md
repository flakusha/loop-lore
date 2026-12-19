<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: sanitizer seed corpus plus streaming/namespaced-attr gaps (FU-8)

**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Caveats:** security, verification owed

**Progress (2026-12-19):** Streaming leg implemented and covered: `createStreamingSanitizer` buffers across chunks (`src/regex/html-sanitize-streaming.ts:161-168`), with chunk-boundary XSS tests in `src/regex/html-sanitize-streaming.edge.test.ts` and `html-sanitize-streaming.test.ts` (94 pass / 0 fail across the four sanitizer suites). Still open: (1) no known-bad seed-corpus fixture file exists - the only fixed seed is the fast-check run seed (`src/regex/html-sanitize.property.test.ts:26`); (2) namespaced attributes are not checked like plain ones - `URL_ATTR` requires a `[\s"'/<]` separator before `href|src` (`src/regex/html-sanitize-core.ts:119`), so `xlink:href`-style values bypass the unsafe-URL strip, and no namespaced-attribute test exists; (3) streaming-vs-whole verdict equivalence is asserted per case, not as a general property.

**Summary:**

Close the FU-8 sanitizer gaps: add a seed corpus that exercises the sanitizer against known-bad inputs, and fix the streaming and namespaced-attribute gaps the corpus exposes (attributes split across chunks, namespaced attributes bypassing checks).

**Context:**

Evidence: .tmp/intercom/FOLLOWUPS-hier-1216.md S2 (sanitizer seed corpus + streaming/namespaced-attr gaps, FU-8) citing FOLLOWUPS-research-1216.md S1.

**Acceptance Criteria:**

- [ ] Seed corpus added: known-bad inputs (including streaming-split and namespaced-attribute cases) pinned as sanitizer fixtures
- [ ] Streaming gap fixed: sanitizer verdict identical whether input arrives whole or in chunks
- [ ] Namespaced-attribute gap fixed: namespaced attributes checked with the same rules as plain attributes
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 75f16a3
