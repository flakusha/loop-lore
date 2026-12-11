<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: llama-swap store.path exposure-or-wontfix with retention

**Status:** Not Started
**Priority:** low
**Effort:** Small
**Epic:** epic-llama-swap
**Tags:** llm, llama-swap, storage, retention
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Decide the story for file-backed llama-swap metrics before it becomes state-dir overgrowth.

**Context:**

Research .tmp/research/llama-cpp-custom-params-2026-11-27.md sections 2.1 and 4 rec 5. store.path keeps activity logs across restarts with persistCaptures in a sibling sqlite capped by captureBuffer; the admin panel edits only enabled/port/path and retention has no story tied to the state-dir maintenance plan.

**Acceptance Criteria:**

- [ ] Either the admin panel exposes store.path/persistCaptures, or a recorded wontfix with retention rationale lands in the ticket.
- [ ] captureBuffer as the existing cap is documented wherever the decision lands.
- [ ] No unbounded growth path remains undocumented.
