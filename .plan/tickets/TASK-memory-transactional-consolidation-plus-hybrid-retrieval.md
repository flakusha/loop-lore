<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: memory transactional consolidation plus hybrid retrieval

**Status:** In Progress
**Priority:** high
**Effort:** Large
**Epic:** epic-memory-knowledge-systems
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability
**Status Note:** 2026-12-31 beyond-0101b lane C: PARTIAL — transactional extraction + hybrid substrate shipped; consolidation pipeline + MMR/domain filter are exact remainder (see Resolution).

**Summary:**

Owner epic: epic-memory-knowledge-systems.md. Fix-first: transactional extraction writes, orphaned-embedding and NaN guards. NOTE: src/memory/shadow-recall.ts is a NEW file, not existing (verified missing 2026-10-29); file the STALE reference or dead code accordingly. Then hybrid plus MMR, domain filter, carry-forward prefs. Defer Ebbinghaus formalization, graph-DB, multimodal memory. Caveats: migration locking, decay misfire deleting live memories.

**Context:**

(fill in before starting: why this change, constraints, alternatives considered.)

**Acceptance Criteria:**

- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated

## Resolution (2026-12-31, beyond-0101b lane C — PARTIAL)

Shipped on dev:
- Transactional store: `db.transaction().execute(...)` `src/memory/extraction-store.ts:72` (BUG comment :66-70); embeddings indexed after commit :69-71.
- Hybrid substrate: cosine `src/memory/embeddings.ts`, `keyphrase-recall.ts`, cross-encoder `rerank.ts:4-20` fail-open to cosine; `shadow-recall.ts` EXISTS (ticket "verified missing 2026-10-29" note stale).
- Budgeted selection: `selectMemoriesWithExpansion` `history-search.ts:245`.

Exact remainder (next slice):
1. Consolidation job: transactional merge/prune/strengthen/abstract episodic→semantic; respect decay-misfire caveat (no timer-only hard delete; cf. `purge.ts` minConfidence/minStrength).
2. MMR diversification over fused candidates in `rerank.ts` (none today).
3. Domain filter applied before rerank.
4. Tests: consolidation idempotency/rollback, MMR diversity, domain exclusion.
AC: transactional [x], hybrid substrate [x], consolidation/MMR/domain/carry-forward-prefs [ ].
