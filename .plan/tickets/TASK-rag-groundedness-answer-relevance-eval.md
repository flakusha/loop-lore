<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: RAG groundedness and answer relevance eval

**Status:** Not Started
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

- [ ] `faithfulness(answer, contexts)` added to `src/rag/eval/metrics.ts` as a pure function.
- [ ] `answerRelevance(answer, query)` added to `src/rag/eval/metrics.ts` as a pure function.
- [ ] Golden cases are scored via AUX calls; no new dependency is introduced.
- [ ] Unit tests cover both metrics.

## Open Questions

git issue: cf8ec7c


**Caveats:** none — no decision gate recorded (XG-02 gate = none). Hazards: pure functions, no authorization boundary, no lock lifecycle, no partial-failure/rollback state, no data races; AUX scoring is idempotent and observable via test output.

