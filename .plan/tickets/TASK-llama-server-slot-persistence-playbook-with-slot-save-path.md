<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: llama-server slot persistence playbook with slot-save-path

**Status:** Done
**Status Notes:** branch `llama-params-followons` (worktree tree/llama-params-followons, dev-independent; commit carrying this update lives on that branch — `git log -- .plan/tickets/TASK-llama-server-slot-persistence-playbook-with-slot-save-path.md` for the hash). Knob `slotPersistence` (default off) in `packages/core/src/config/schema/auto-start.ts` + meta; spawn wiring + `resolveSlotSavePath` in `src/services/server-external-manager/start-llama.ts` (`<resolveInstanceDir()>/llama-slots`, mkdir on demand); doc paragraph in `docs/guide/local-models.md`; flag-on/off covered in `start-llama-gaps.test.ts`; regenerated schema artifacts via the repo generators.
**Priority:** medium
**Effort:** Small
**Epic:** epic-llama-swap
**Tags:** llm, llama-swap, kv-cache
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Persist KV slots across restarts for the auto-started llama-server.

**Context:**

Research .tmp/research/llama-cpp-custom-params-2026-11-27.md sections 2.2 and 4 rec 4. Upstream supports --slot-save-path plus /slots save/restore; start-llama.ts passes no slot path and the instance-dir layout has no slot-state convention, so every restart re-processes prompts from scratch.

**Acceptance Criteria:**

- [x] start-llama.ts passes --slot-save-path pointing under the instance state dir, default off behind an explicit flag.
- [x] One doc paragraph records the convention plus the revisit trigger for id_slot pinning (only if prompt-cache hit rates disappoint).
- [x] Tests cover flag-on path wiring and flag-off omission.
