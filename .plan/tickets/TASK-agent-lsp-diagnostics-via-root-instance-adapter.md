<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Agent LSP diagnostics via root instance adapter

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Wire the agent-facing go-to-definition, find-references, and diagnostics tools from `TASK-harness-agent-lsp-diagnostics` through the root-keyed shared instance registry, without a second LSP server implementation.

**Context:**

Verified 2026-12-04: `src/integrations/lsp/handler.ts:74-96` keeps an inbound editor connection's `docs` Map and binding (database, role, userId, profile, chatId, actorId) per handler; `src/integrations/harness/isolation-gate.ts:22-26` requires one principal per binding and never shares subscriptions across users; `src/integrations/harness/repo-access/principal-scope.ts:118-201` supplies the principal-scoped root used as the registry key. `.tmp/research/shared-lsp-ast-inventory-1204.md` finds no outbound LSP client today and warns that wiring Serena/ast-grep through the MCP bridge without root-keyed sharing is where duplicate processes would appear. Backend choice remains blocked on the Serena license verdict: `.tmp/research/vendor-remaining-deps-1204.md:34-51,69-75` verifies no new vendor pin is needed for the installed TypeScript compiler API and marks Serena an operator license decision (do not vendor before verdict). This ticket consumes `TASK-root-keyed-shared-lsp-ast-instance-registry`; it does not reimplement it.

**Acceptance Criteria:**

- [ ] Definition, references, and diagnostics tools call the registry's acquire/release seam keyed by the agent's scoped root; no second LSP server implementation or independent process per agent.
- [ ] Backend timeouts and acquire/release lifetimes span slow local honkbox/llama-swap turns (>60 s); no re-acquire churn or eviction mid-turn.
- [ ] Per-agent document overlays stay private: unsaved buffers and binding credentials are never shared across principals; only registry-managed saved/HEAD state is shared.
- [ ] Tools remain read-only and subagent-inheritable via `registerTool` + `filterRegistry`/`subagentSubset` role gating; location lists and per-file diagnostics are token-bounded and caps appear in tool descriptions.
- [ ] Backend selection waits on the Serena license verdict from `TASK-harness-ast-layer-consumption-research` and the vendor research; no Serena vendoring before that verdict.
- [ ] Tests cover definition/reference round-trip on a fixture, diagnostics parsing, role-gate filtering, and one-instance reuse for two agents on the same root.
- [ ] `bun run check` green.

## Related Files

- `src/integrations/lsp/handler.ts` (extend, do not fork)
- `src/harness/tool-registry.ts` (`filterRegistry`, `subagentSubset`)
- `src/integrations/harness/isolation-gate.ts`, `src/integrations/harness/repo-access/principal-scope.ts`
- `.tmp/research/shared-lsp-ast-inventory-1204.md`, `.tmp/research/vendor-remaining-deps-1204.md`

**Related:** `TASK-harness-agent-lsp-diagnostics`, `TASK-root-keyed-shared-lsp-ast-instance-registry`, `TASK-harness-ast-layer-consumption-research`, `epic-harness-integration.md`
