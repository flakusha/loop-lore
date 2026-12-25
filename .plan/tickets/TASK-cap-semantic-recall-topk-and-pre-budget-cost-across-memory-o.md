<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Cap semantic recall topK and pre-budget cost across memory owners

**Status:** Done
**Priority:** medium
**Effort:** Small
**Epic:** epic-memory-knowledge-systems

**Summary:** The memories section calls semanticRecall with topK = mutable.length over speaker 50 + 5 per other participant, with a batch vector load. Token budget caps output tokens but not rerank work; cost grows with party size. External backends merged at this phase must also be capped before merge, not after. **Context:** Research .tmp/research/memory-management-injection-shipped-2026-11-24.md gap 5. Evidence: src/assistant/prompt/sections/memories.ts:106-124, OTHER_MEMORY_CAP=5 (line 53). **Acceptance Criteria:** bounded topK per owner and global pre-budget candidate cap; external topK capped before merge; test with multi-participant chat proves bounded vector-load size. **Caveats:** cap must not starve small chats (floor); observability (log truncated counts); stale embedding rows skipped, not fatal.


## Resolution

Implemented in worktree `next-wave-1219d`.

- `src/memory/embeddings.ts:125` — `SEMANTIC_RECALL_CAP = 64` shared ceiling for semantic recall candidates and topK.
- `src/memory/embeddings.ts:132-165` — `logRecallTruncation` emits one metadata-only warn line per recall when candidates (or effective topK) are truncated; <=64 stays silent.
- `src/memory/embeddings.ts:178-200` — `rankBySimilarity` clamps topK and candidate slice; `:210-226` — `getStoredVectors` slices ids to cap before batched vector load; `:259-290` — `semanticRecall` caps candidate ids and topK before merge/rerank and passes capped values inward so a recall logs once.
- Callers: `src/assistant/prompt/sections/memories.ts:141-147` and `src/search/providers/memories.ts:137-140` route through the shared `semanticRecall`/`rankBySimilarity`/`getStoredVectors` boundary.
- Tests: `src/memory/embeddings.test.ts:535-608,610`, `src/assistant/prompt/sections/memories.test.ts`, `src/search/providers/memories.test.ts`.

Verification (lane): `bun test --isolate src/memory/embeddings.test.ts src/assistant/prompt/sections/memories.test.ts src/search/providers/memories.test.ts` → 51 pass / 0 fail; eslint 0 errors; dprint exit 0.

Residuals:
- `SEMANTIC_RECALL_CAP = 64` truncates candidates in fetch order when 65+ arrive (candidate tail dropped, not lowest-similarity); <=64 behavior unchanged; one metadata-only truncation warning per recall — `src/memory/embeddings.ts:161-164,214-215,267-268`.
