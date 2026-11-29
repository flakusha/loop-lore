<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: desired context window and promote pruned messages to memory

**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Epic:** epic-chat-context-optimization.md
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

The chat context size is a hardcoded 32K token cap regardless of model window, and messages evicted by pruning are only logged as promotion candidates. Both are shipped seams with no wiring.

**Evidence (dev 2026-11-18):** MAX_TOKENS=32_000 at src/chat/context/context-pruning.ts:18; promotion candidates logged only at :95-103; unused promotion seam src/chat/memory-promotion.ts:52-95; no recommended_context_tokens key in config (grep empty).

**Scope:** resolve desired context as min(configured desired, model max); add recommendedContextTokens server config; persist selected pruned messages through the memory-promotion seam with scope and dedup metadata.

**Acceptance Criteria:**

- [x] 128K model no longer prunes at 32K — `src/generation/auto-gen/context-pruning-desired-window.test.ts:96` (80K tokens against a 128K registered window: no prune, no hidden rows); resolver at `context-pruning.ts:55,241`
- [x] desired 4096 setting trips pruning earlier — `context-pruning-desired-window.test.ts:117`; server-only value wired at `auto-generation.ts:212`, config default/bounds at `packages/core/src/config/sections/prompt.ts:22,103,142`
- [x] promoted rows appear in actor_memories — `context-pruning.ts:173` via ownership-checked `promoteMessagesToMemories`; dedup/ownership proof at `context-pruning-desired-window.test.ts:150`
- [x] quiet chats unchanged — `context-pruning-desired-window.test.ts:196` (no hidden rows, no memories)

**Context:**

Dev had already shipped model-window resolution and promotion persistence under `src/generation/auto-gen/context-pruning.ts` (the ticket's original `src/chat/context/context-pruning.ts` premise is stale). The remaining gap was the operator-supplied desired window: `prompt.recommendedContextTokens` is a server-only config key (0 = auto, 1024..2_000_000 explicit), resolved as `min(desired, model max)` with a 32K fallback when no model window is registered. No client input reaches it. Schemas were regenerated with `bun run schemas:check:fix`. Worktree-only; dev finalize pending.
