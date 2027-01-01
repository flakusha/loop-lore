<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Wire context pruning into prompt assembly

**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status:** Not Started
**Priority:** High
**Effort:** Medium
**Epic:** epic-logic-reconciliation

## Summary

`pruneMessages()` in `src/chat/pruning.ts` is fully implemented (250+ lines, scoring + pruning algorithm) but never called. Context windows grow unbounded — no pruning or memory promotion occurs.

## Current State

- `ContextCompactor` in `generation/context-compactor.ts` is used as a fallback in `generate-route.ts` (line ~200)
- `pruneMessages()` in `chat/pruning.ts` is never called anywhere
- `promoteMessagesToMemory()` in `chat/memory-promotion.ts` is never called anywhere
- `ContextCompactor` does basic token-based trimming, not score-based pruning with memory promotion

## Fix

In `PromptAssembler.assemble()`:

1. After loading messages, call `pruneMessages()` with `DEFAULT_PRUNING_CONFIG`
2. For promoted messages, call `promoteMessagesToMemory()` to store them as long-term memories
3. Use pruned message list for prompt assembly

## Acceptance Criteria

- [ ] `pruneMessages()` is called during prompt assembly
- [ ] Promoted messages are stored via `promoteMessagesToMemory()`
- [ ] Pruned messages are removed from context but stored in memory
- [ ] Tests pass: `bun test src/chat/ src/generation/`

## Amendment (2026-12-19, W6 — CM-pruning-ticket-premise)

Premise update: `pruneMessages()` and memory promotion are already called from auto-generation — `src/generation/auto-gen/auto-generation.ts:205-207` invokes `checkAndPruneContext()`, which calls `pruneMessages()` and `promoteMessagesToMemories()` (`src/generation/auto-gen/context-pruning.ts`; tests `context-pruning.test.ts`, `context-pruning-p0.test.ts`). The remaining scope of this ticket is pruning (and promotion) inside `PromptAssembler.assemble()` (`src/assistant/prompt-assembler.ts`) after messages are loaded, using the pruned list for prompt assembly.
