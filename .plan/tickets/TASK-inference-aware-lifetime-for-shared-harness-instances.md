<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Inference-aware lifetime for shared harness instances

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Make shared LSP/AST/harness instance lifetimes inference-aware. Local honkbox/llama-swap inference on this machine may exceed 60 s, so any idle TTL, health timeout, or eviction path for shared LSP/AST/harness instances must exceed observed local inference latency and must never evict an instance while a lease or request is held. Bound idle cost with the instance cap (default 2), not a short TTL.

**Context:**

Operator note 2026-12-04: local honkbox/llama-swap inference may be slower than 60 s. The shared-instance registry currently ships a 60 s idle TTL; the registry slice raised the default to 10 minutes in worktree-only commit `b0e1d427a`. This ticket carries the cross-cutting lifetime rule for every shared LSP/AST/harness instance: timeouts and eviction must outlast measured local inference latency, and no instance may be reclaimed mid-lease. Idle resource cost stays bounded by the instance cap (default 2) rather than by a sub-minute TTL.

**Acceptance Criteria:**

- [ ] Every idle TTL, health timeout, and eviction path for shared LSP/AST/harness instances exceeds observed local honkbox/llama-swap inference latency on this machine.
- [ ] No instance is evicted, replaced, or re-created while a lease or request is held; TTL and health clocks start only when no lease is held.
- [ ] Idle cost is bounded by the instance cap (default 2), not by a short TTL.
- [ ] Tests use injected clocks and fake instances; no test starts real inference or spawns a real LSP/harness process.
- [ ] Telemetry for reuse and eviction is a nice-to-have and does not block this slice.

**Related:** `TASK-root-keyed-shared-lsp-ast-instance-registry`, `TASK-agent-lsp-diagnostics-via-root-instance-adapter`, `epic-harness-integration.md`
