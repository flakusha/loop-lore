<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: RAG query generation multi query fusion

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-rag-evaluation-observability

**Summary:** AUX ragQueries rewriting + pure mergeRanked for /rag-search and /rag-ask behind quota.
**Context:** XG-07 (2026-12-13 duplicate check); two RRF tickets own fusion.
**Acceptance Criteria:** Multi-query rewrite, shared pure merge, quota gate, RRF cross-links.

## Summary

Add AUX `ragQueries` conversation rewriting and a pure `mergeRanked` consumed by `/rag-search` and `/rag-ask` behind quota. Cross-link both RRF tickets and do not reimplement fusion. This is XG-07 from the 2026-12-13 duplicate check.

## Context

Under epic-rag-evaluation-observability. Two reciprocal-rank-fusion tickets already exist; reuse their fusion primitive instead of duplicating it.

## Acceptance Criteria

- [ ] AUX `ragQueries` rewrites the conversation into multiple retrieval queries.
- [ ] Pure `mergeRanked` function added and consumed by both `/rag-search` and `/rag-ask`.
- [ ] Multi-query path is quota-gated.
- [ ] Both RRF tickets are cross-linked; fusion is not reimplemented here.

## Open Questions

**Caveats:** none — no decision gate recorded (XG-07 gate = none). Hazards: quota enforcement at the request boundary; pure merge is idempotent; no lock lifecycle; observable via existing RAG metrics.

