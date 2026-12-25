<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: RAG known-answer eval harness (30+ Qs, chunks/questions JSONL)

**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Epic:** epic-rag-evaluation-observability
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

RAG-slice enabler #4 from .tmp/research/external-brains/05-rag.md. The question set outlives every later decision. 30+ hand-written known-answer Qs over own memories + chunks.jsonl/questions.jsonl harness (Big Iron pattern). Hybrid RRF exists (TASK-hybrid-search-rrf-fusion-plus-rerank); caption-to-memory has fact-capture; grade-gate has grade-gated ticket. This harness measures them: hit@1/hit@3/MRR before vs after; reranker adoption rule (hybrid+MiniLM-L6-top-10 beats hybrid hit@3 by >=3/30 at <=1s/query CPU, else leave out — Big Iron measured +1/30 tie). Frameworks: Ragas metrics, DeepEval. Default cross-encoder family bge-reranker-v2-m3 class — never adopt on reputation (bge-base measured WORSE than hybrid at 12s/query CPU). Explicit non-recs: no Qdrant/pgvector, no CLIP until caption retrieval proves lossy, no inline LLM-rerank.

**Context:**

The question set outlives every retrieval decision, so it is checked in as plain JSONL: `src/rag/eval/golden/known-answer/chunks.jsonl` (corpus passages) and `questions.jsonl` (hand-written questions with `expectedChunkIds`). `src/rag/eval/known-answer.ts` loads them into the existing `GoldenSuite` so `runSuite` scores them unchanged, and `summarizeRanks` reports hit@1 / hit@3 / MRR. Constraints: no new dependency, no retriever baked in (the suite takes any `Retriever`). Alternatives: a TS-only fixture array (less portable, harder to extend by hand) and a full framework (Ragas/DeepEval - rejected for now, no dependency).

**Acceptance Criteria:**

- [x] 30+ hand-written known-answer questions in `questions.jsonl`, each backed by an existing chunk.
- [x] `chunks.jsonl` corpus fixture with stable chunk ids and document ids.
- [x] Loader converts fixtures to `GoldenSuite` and rejects unknown chunk references.
- [x] Runner reports hit@1, hit@3 and MRR (`summarizeRanks`).
- [x] Tests cover fixture integrity, conversion, rank summary and JSONL errors.
- [ ] Run the suite against a real retriever and record baseline hit@1/hit@3/MRR.
- [ ] Apply the reranker adoption rule to a measured baseline (not yet measured - never adopt on reputation).

## Progress

- 32 questions over 13 chunks (`chunk-*` ids); docs map 1:1 to a chunk today, so document-level and chunk-level expectations coincide.
- Baseline numbers are deliberately absent until a real retriever is wired; the harness runs with any `Retriever`, including the production RAG service.
