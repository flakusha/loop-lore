<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Memory Compact Pointer To Message Chain

**Status:** Done
**Status Note:** 2026-12-31 beyond-0101b lane C: STALE close — pointer chain, dereference, neighbor walk, low-confidence fallback built on JSON-column schema (see Resolution). Dedicated `memory_pointers` table/1024-char cap/role_label superseded by `source_message_ids`/`source_chat_ids`; not rebuilt.
**Priority:** high
**Effort:** Medium
**Epic:** epic-memory-knowledge-systems
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability
**Tags:** memory, pointer, source-chain

**Summary:**
Memory content compact and precise event description; full discovery by reading old context. Memory row carries a pointer chain to the precise chat message (and neighbors) instead of duplicating chat history.

**Context:**
Current memory storage can grow unbounded as LLM-extracted snippets accumulate and re-sum. The world-RPG epic batch wants memory rows to be tiny: 1-3 sentences + a list of pointers (chatId, messageId, +/- neighbor window) that the prompt assembly dereferences on demand.

**Acceptance Criteria:**
- Schema change: `actor_memories.content` becomes max 1024 chars; new `memory_pointers(memory_id, chat_id, anchor_message_id, neighbor_window_up, neighbor_window_down, role_label)` (multiple rows per memory).
- Composer code path: when emitting a memory, dereference each pointer by fetching the surrounding messages (<=80 lines combined); fall back gracefully if pointer is broken (chat deleted, message pruned).
- Threshold fallback: low-confidence recall (per FEA-2026-063) loads full context; high-confidence emits the compact summary.
- Tests: emitter writes pointer, not full text; dereference resolves chain; broken pointer does not crash.

## Resolution (2026-12-31, beyond-0101b lane C — STALE close, alternate schema)

2026-11-09 note is stale. Built on dev:
- Chain at extraction: `MemoryProvenance.sourceMessageIds/sourceChatIds` `src/memory/extraction-store.ts:24-35`, written in store transaction (`extraction-store.ts:62-63`); types `src/memory/types.ts:94-97`.
- Dereference: `reconstructMessageChain` `src/memory/history-search.ts:148` (legacy fallback :164, broken rows skipped :178).
- Neighbors: `walkMessageChain` up/down `history-search.ts:83` (clean break :111).
- Budgeted expansion: `expandMemoryContext` `history-search.ts:194` token-capped with `truncated` flag (~80-line target realized as token budget).
- Threshold fallback: `selectMemoriesWithExpansion` `history-search.ts:245` expands below confidence 0.5 (:256-262).
- Tests: `src/memory/history-search.test.ts` pass 2026-12-31 (43 pass/0 fail across 4 lane-C suites).

Deviations accepted, not rebuilt: no separate `memory_pointers` table (JSON columns carry chain), no 1024-char content CHECK, no `role_label`.
