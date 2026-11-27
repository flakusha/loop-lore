<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: llama-server slot persistence playbook with slot-save-path

**Status:** Not Started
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

- [ ] start-llama.ts passes --slot-save-path pointing under the instance state dir, default off behind an explicit flag.
- [ ] One doc paragraph records the convention plus the revisit trigger for id_slot pinning (only if prompt-cache hit rates disappoint).
- [ ] Tests cover flag-on path wiring and flag-off omission.
