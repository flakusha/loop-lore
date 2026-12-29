<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Tokenizer-based prognosis estimate

**Status:** Not Started
**Status Note:** [2026-12-29] rescoped against dev a03033615 — Step 1 (codepoint-aware estimator) is DONE (see Resolution); calibration and the Step-2 tokenizer decision remain open.
**Priority:** medium
**Effort:** Medium
**Epic:** epic-model-rankings-history
**Caveats:** stale state, partial failure, observability

**Summary:**

Operator decision 2026-12-20 (prognosis): keep (a) chars/4 now, PLAN (b) real token counting — non-English characters must not be counted as proposed (chars/4 badly undercounts CJK/multibyte). Planning only this round; no tokenizer implementation in the landing stack.

**Context:**

`estimateTokensForPrompt` (`src/generation/routing/task-signal.ts:61`) is `ceil(totalChars/4)`, consumed at `src/generation/generate-route/handler.ts:274` for the D5 prognosis check in `pool.ts`. chars/4 encodes ~4 English chars/token; CJK text is ~1 token per character, so a 4000-char Chinese prompt estimates 1000 tokens vs ≈4000 real — prognosis admits capped candidates without headroom (429-fold backstop pays a failed attempt).

## Plan sketch

1. Keep the seam: replace only `estimateTokensForPrompt` internals; signature/caller unchanged.
2. ~~Step 1 (no new dep): codepoint-aware estimator — iterate code points, bucket by script/range (ASCII ≈ chars/4, CJK ≈ 1 token/codepoint, other multibyte weighted between); calibrate against provider-reported prompt tokens already recorded via the token ledger.~~ Step 1 SHIPPED (minus calibration): `estimateTokensForPrompt` (`src/generation/routing/task-signal.ts:115-125`) now iterates code points and buckets by script density (`isDenseCodePoint`, `task-signal.ts:69-101`), verified on dev a03033615. REMAINING: calibration against provider-reported prompt tokens.
3. Step 2 (only if still misleading): per-family real BPE tokenizers behind the same seam. Provider count_tokens APIs are post-hoc — last resort.
4. Tests: CJK-only, mixed, emoji-heavy, ASCII fixtures; prognosis regression with CJK system prompt mirroring the `c06056afb` assembled-prompt test.

**Acceptance Criteria:**

- [ ] Estimator counts CJK/multibyte within calibrated tolerance (fixture tests)
- [ ] ASCII behavior unchanged within tolerance
- [ ] Prognosis/CJK regression test green; existing pool/handler suites green

**Dependencies:** TASK-autorouting-shared-ledger-aux-urgency (prognosis); .tmp/intercom/DECISIONS-autorouting-next-2026-12-20.md §5


## Resolution (Step 1 — 2026-12-29)

Verified on dev a03033615: Step 1 of the Plan sketch is DONE.
`estimateTokensForPrompt` (`src/generation/routing/task-signal.ts:115-125`)
no longer does `ceil(chars/4)`: it iterates code points and accumulates
per-codepoint quarter-token weights, with dense-script ranges (CJK unified
and extensions, Kana, Hangul, emoji/pictographs — `isDenseCodePoint`,
`task-signal.ts:69-101`) weighted at ~1 token/codepoint and ASCII/other
multibyte at lower weights. The seam (signature and caller) is unchanged,
as the sketch required.

REMAINING OPEN SCOPE: (a) calibration of the estimator against
provider-reported prompt tokens recorded in the token ledger;
(b) Step 2 (per-family real BPE tokenizers) only if the calibrated
estimator is still misleading; (c) the CJK/mixed/emoji fixture tests and
the prognosis regression test from the sketch.
(c) the CJK/mixed/emoji fixture tests and
the prognosis regression test from the sketch.

Tests 2026-12-29 (worktree next-cycle-1229a): fixture table (ASCII, Han/Kana/Hangul,
mixed, emoji-heavy, combining marks, Cyrillic, fullwidth), multi-message split,
monotonicity, dense >= 1 token/codepoint, and large-input ASCII ceil(chars/4)
landed in `src/generation/routing/task-signal.test.ts` (35 tests). The sketch"s
prognosis regression landed as `handleGenerate — D5 prognosis over assembled
prompt (CJK estimate)` in `src/generation/generate-route.test.ts`, mirroring the
sibling assembled-prompt test but sized (1200 Han codepoints vs a fresh
1000-token/day headroom) so it FAILS if the estimator regresses to ceil(chars/4).
ACs stay unticked pending the calibration leg; the estimator-fixture AC is now
covered by tests but the calibrated-tolerance wording is not yet satisfiable.

