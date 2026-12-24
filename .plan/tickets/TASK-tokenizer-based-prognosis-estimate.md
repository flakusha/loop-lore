<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Tokenizer-based prognosis estimate

**Status:** Not Started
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
2. Step 1 (no new dep): codepoint-aware estimator — iterate code points, bucket by script/range (ASCII ≈ chars/4, CJK ≈ 1 token/codepoint, other multibyte weighted between); calibrate against provider-reported prompt tokens already recorded via the token ledger.
3. Step 2 (only if still misleading): per-family real BPE tokenizers behind the same seam. Provider count_tokens APIs are post-hoc — last resort.
4. Tests: CJK-only, mixed, emoji-heavy, ASCII fixtures; prognosis regression with CJK system prompt mirroring the `c06056afb` assembled-prompt test.

**Acceptance Criteria:**

- [ ] Estimator counts CJK/multibyte within calibrated tolerance (fixture tests)
- [ ] ASCII behavior unchanged within tolerance
- [ ] Prognosis/CJK regression test green; existing pool/handler suites green

**Dependencies:** TASK-autorouting-shared-ledger-aux-urgency (prognosis); .tmp/intercom/DECISIONS-autorouting-next-2026-12-20.md §5

