<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: RAG groundedness and answer relevance eval

**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Epic:** epic-rag-evaluation-observability

**Summary:** Add faithfulness + answerRelevance metrics to src/rag/eval/metrics.ts, scored via AUX.
**Context:** XG-02 (2026-12-13 duplicate check); epic-rag-evaluation-observability (git issue 9ef32dd).
**Acceptance Criteria:** Pure metrics plus golden-case AUX scoring, no new dependency.

## Summary

Add RAG answer-quality evaluation metrics: `faithfulness(answer, contexts)` and `answerRelevance(answer, query)` in `src/rag/eval/metrics.ts`, with golden cases scored via AUX. Pure functions only, no new dependency. This is XG-02 from the 2026-12-13 duplicate check.

## Context

Under epic-rag-evaluation-observability (git issue 9ef32dd). No answer-groundedness or answer-relevance metric ships today.

## Acceptance Criteria

- [x] `faithfulness(answer, contexts)` added to `src/rag/eval/metrics.ts` as a pure function.
- [x] `answerRelevance(answer, query)` added to `src/rag/eval/metrics.ts` as a pure function.
- [x] No new dependency; both metrics accept an injected AUX judge (`{ isSupported }` / `{ score }`) with a deterministic default.
- [ ] Golden cases are scored via real AUX calls.
- [x] Unit tests cover both metrics.

## Progress

- Metrics: `faithfulness` (sentence-support share) and `answerRelevance` (query-term coverage) plus `firstRelevantRank`, all pure and clamped to `[0, 1]`; an AUX model plugs into the options object, the default stays lexical.
- `answerRelevance`'s default is query-term recall (symmetric to `recallAtK`); ticket line 12's summary says "answerRelevance" without a formula, so the default can be swapped for an AUX judge without changing call sites.
- Remaining: score `golden/*.json` suites through an actual AUX call; the seam exists but no model is wired in this lane.

## Open Questions

git issue: cf8ec7c


**Caveats:** none — no decision gate recorded (XG-02 gate = none). Hazards: pure functions, no authorization boundary, no lock lifecycle, no partial-failure/rollback state, no data races; AUX scoring is idempotent and observable via test output.

