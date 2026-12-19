<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness task-signal model routing

**Status:** In Progress
**Status Note:** `task-signal.ts` + `router.ts` shipped and production-wired at `src/generation/providers/registry.ts:223-244`; `router.test.ts` and `task-signal.test.ts` both exist. The board-quality axis is now implemented in the promotion-1204 worktree (`src/generation/routing/quality.ts`, `highest-quality` strategy, `qualityByModel`/`setBoardScores` in `profile-selector.ts`, board rows loaded at `harness/queue.ts` boot). Remaining: a full-check coverage-floor readout before calling the ticket done (not run in this worktree); status stays In Progress.
**Priority:** high
**Effort:** Large
**Epic:** epic-harness-integration
**Summary:** Route each LLM request to the best model by explicit task signal, not config order. New `src/generation/routing/` policy layer on top of the scheduler; scheduler machinery stays in `epic-llm-request-scheduler.md`.
**Context:** Failover today is provider-ordered with no task discrimination (`providers/registry.ts:181-208 buildFailoverList`, `call-with-failover.ts:29-67`). `resolveModelRole` (`admin/model-roles.ts:53-100`) is a static 4-slot resolver. All 11 `AuxTaskName` types share one Auxiliary model with a 2000ms timeout (`aux-pipeline/runner.ts:51-149`).
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Acceptance Criteria

- [ ] `src/generation/routing/task-signal.ts` defines `TaskSignal { taskType; contextSize?; estimatedTokens?; requiresCapabilities?; priority?; budgetMs?; budgetTokens? }`; every dispatch call site sets its class explicitly (generate-route → `interactive-turn`, auto-gen → `auto-gen`, aux → per-`AuxTaskName` `toTaskSignal()`, embeddings/rerank → background). No LLM call to classify (deadlock rule).
- [ ] `src/generation/routing/router.ts` implements `ModelRouter.route(signal, models)` → ordered primary + fallbacks with strategies `capability-match | cheapest | fastest | round-robin`, selected via `config.generation.routing { strategy; fallbacks?; rules? }` in `src/config/schema/generation.ts`.
- [ ] `ProviderCapabilities` (`providers/types.ts:14-31`) gains `costPer1kTokens?; avgLatencyMs?; contextWindow?; maxOutputTokens?`; `buildFailoverList` accepts optional `TaskSignal`; `callWithFailover` consumes the router-scored list.
- [ ] Unit tests: strategy ordering, capability filtering, deterministic route for same signal, default route when signal omitted. `bun run check` green incl. 80% per-module floor.

## Related Files

- `src/generation/routing/` (new), `src/generation/providers/registry.ts`, `call-with-failover.ts`, `types.ts`
- `src/config/schema/generation.ts:99-109`, `src/aux-pipeline/runner.ts`, `types.ts`, `src/admin/model-roles.ts`
- `.plan/epics/epic-llm-request-scheduler.md` (scheduler seam this feeds)

*Sync pending: no git issue yet — register via `giwt ticket` / `bun run plan:sync`.*


git issue: ca8751c
