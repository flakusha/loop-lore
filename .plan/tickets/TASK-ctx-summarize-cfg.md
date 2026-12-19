<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Ctx Summarize Cfg

**Status:** In Progress
**Status Note (2026-12-19, W6 — CM-compaction-state):** LLM summarizer wired with `prompt.compactionModelRole` (ruling 11b); configurable strategy/window size remain open.
**Priority:** medium
**Effort:** Medium
**Summary:** (none captured)
**Context:** (none captured)
**Acceptance Criteria:** (none captured)


**Status**: In Progress
**Priority**: medium
**Labels**:
**Assignee**:
**Epic:** epic-chat-context-optimization
**Related**:

## Summary

Configurable strategy (sliding/summarize/truncate) + lossless window size per mode; wire into build-prompt (stop hardcoding 0.85/keepLast)

## Acceptance

- [ ] Complete

## Amendment (2026-12-19, W6 — CM-compaction-state)

Operator ruling 11b enabled the LLM summarizer with configurable general/aux model selection. Landed in lane W2: `prompt.compactionModelRole` (`aux` default / `general`, `packages/core/src/config/sections/prompt.ts`); `llmSummarizer` in `src/generation/summary-checkpoint.ts` calls the `context-compaction` aux task with the selected role and degrades to the extractive fallback; `src/generation/context-compactor.ts` samples the middle band instead of discarding it; production callers pass `config` (`src/generation/generate-route/build-prompt.ts`, `src/generation/auto-gen/prepare-generation.ts`). Remaining: configurable strategy selection (sliding/summarize/truncate) and lossless window size per mode. Evidence: `FIXED-chat-core-fixes-1218-laneW2.md`.
