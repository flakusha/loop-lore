<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Root-keyed shared LSP/AST instance registry

**Status:** In Progress
**Priority:** high
**Effort:** Large
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Build a root-keyed, in-process shared LSP/AST instance registry so concurrent agents targeting the same worktree reuse one service instance instead of spawning a fresh process per call.

**Context:**

Verified 2026-12-04: `src/harness/worktree-scope.ts:179-224` memoizes one detected worktree root per process; `src/integrations/harness/repo-access/principal-scope.ts:118-201` derives roots from the principal (user explicit root, internal-service repo root, external-agent worktree confined under canonical `tree/`); `src/integrations/lsp/handler.ts:74-96` keeps `docs` and binding credentials per connection; `src/integrations/harness/isolation-gate.ts:22-26` states subscriptions are never shared across users. `.tmp/research/shared-lsp-ast-inventory-1204.md` (Keying / Practical danger) finds no instance registry or daemon: today each `ctx_call`/`rtk_run`/`sandbox_run` spawns a fresh lean-ctx child and each editor spawns its own LSP server; N concurrent agents on the same root get N independent caches. `.tmp/research/vendor-remaining-deps-1204.md:34-51,69-75` confirms installed TypeScript compiler API/tsgo need no new pin. The sibling worktree `tree/shared-lsp-ast-registry-1204` landed the pure in-process slice worktree-only as GPG commit `46669508bc00d75737fe5c8c86ddcc13ba954a7e` (`feat(harness): add resource-bounded shared instance registry`): `src/harness/instance-registry.ts` (202L) and `src/harness/instance-registry.test.ts` (206L); 8 pass / 0 fail, typecheck/format/size-strict/eslint green, no process spawns.

**Implementation slice (2026-12-04):** `createInstanceRegistry<T>(options)` returns an `InstanceRegistry` (`acquire`, `sweep`, `liveCount`); `acquire` resolves an `InstanceKey` of canonical root/HEAD/toolchain/principal and returns a typed `AcquireResult` with an idempotent `InstanceLease` (`dispose`) or a `RegistryError` (`invalid_root` / `capacity`) before the injected `create` factory runs. Resource guarantee: default cap 2 and 10-minute idle TTL (verified in worktree-only commit `b0e1d427a`: `DEFAULT_IDLE_TTL_MS` 60_000 → 600_000), refcounted reuse, TTL eviction driven by `acquire`/`sweep` only (no background timer), and no process spawn, socket, or new dependency.

**Acceptance Criteria:**

- [x] Instance key is the canonical `realpath(root)` + repository HEAD + toolchain identity + principal; equivalent keys reuse one instance and distinct keys (different root, HEAD, toolchain, or principal) never share one. Refusals are explicit and typed, never a silent spawn or a cross-principal fallback.
- [x] Reuse is refcounted: acquire/release pairs track live consumers, at capacity the acquire returns a typed capacity-refusal error instead of spawning another process, and idle instances are evicted with their resources released.
- [x] Idle TTL outlasts local inference latency; TTL starts only when no lease is held, and no instance is evicted mid-request. Idle cost stays bounded by the cap, not by a sub-minute TTL.
- [ ] LSP document views and credentials remain per-agent: no shared `docs` Map, binding, or unsaved-buffer overlay crosses a principal boundary. The AST cache holds only saved/HEAD content; unsaved buffers stay agent-local.
- [x] Cross-process discovery and any shared daemon are explicitly deferred and decision-gated; document why the in-process slice is safe and where a future decision would change it.
- [x] Tests prove no extra process spawn at the cap (spawn seam spy), reuse for identical keys, isolation for differing keys, and eviction after idle/refcount release.
- [ ] `bun run check` green.

## Related Files

- `src/harness/worktree-scope.ts` (memoized default scope root)
- `src/integrations/harness/repo-access/principal-scope.ts` (principal-derived roots, tree/ confinement)
- `src/integrations/lsp/handler.ts` (per-connection docs and credentials)
- `src/integrations/harness/isolation-gate.ts` (one binding per principal)
- `.tmp/research/shared-lsp-ast-inventory-1204.md`, `.tmp/research/vendor-remaining-deps-1204.md`

**Related:** `TASK-harness-agent-lsp-diagnostics`, `TASK-agent-lsp-diagnostics-via-root-instance-adapter`, `TASK-shared-read-only-ast-index-keyed-by-root-head-and-toolchain`, `TASK-harness-ast-layer-consumption-research`, `epic-harness-integration.md`
