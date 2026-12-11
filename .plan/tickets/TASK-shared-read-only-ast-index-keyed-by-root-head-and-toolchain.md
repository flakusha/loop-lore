<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Shared read-only AST index keyed by root HEAD and toolchain

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Provide a shared read-only AST index keyed by root, HEAD, and toolchain, consuming the already-installed TypeScript compiler API and probing tsgo — with no new vendor pin and no unsaved-buffer overlay.

**Context:**

Verified 2026-12-04: `.tmp/research/vendor-remaining-deps-1204.md:34-51,59,69-75` finds `typescript@5.9.3` (Apache-2.0, installed, load-bearing) and `@typescript/native-preview`/tsgo (Apache-2.0, installed, `unstable/ast` API unverified), with the ranked verdict "no new pin" — reuse the compiler API, probe tsgo's `unstable/ast`, keep Serena/ast-grep gated on the operator license decision. `.tmp/research/shared-lsp-ast-inventory-1204.md` (AST / Keying sections) finds no agent-facing AST service: compiler AST appears only in gates, and no shared index exists; lean-ctx/MCP/AST processes are otherwise per-call or per-config. `src/harness/worktree-scope.ts:179-224` and `src/integrations/harness/repo-access/principal-scope.ts:118-201` provide the canonical root and principal scoping used by the registry. This ticket is the read-side consumer of `TASK-root-keyed-shared-lsp-ast-instance-registry` and is distinct from the LSP process-sharing ticket: it shares parsed symbols, not a language-server process.

**Acceptance Criteria:**

- [ ] Symbol/outline tools build a read-only index from the installed TypeScript compiler API using the registry key (canonical root + HEAD + toolchain); identical keys reuse the index, HEAD or toolchain changes invalidate it.
- [ ] tsgo's `unstable/ast` is probed behind a decision gate; no production dependency on an unverified unstable API and no new vendor pin or dependency addition.
- [ ] No unsaved-buffer overlay enters the shared index: only saved/HEAD content is indexed; agent-local edits stay local and are refreshed through the LSP document view in `TASK-agent-lsp-diagnostics-via-root-instance-adapter`.
- [ ] Symbol and outline results are token-bounded (capped counts and truncated signatures) with the caps stated in tool descriptions; write/edit operations stay out of scope.
- [ ] Tests cover reuse on an identical key, invalidation on HEAD/toolchain change, saved-only indexing, and bounded output; `bun run check` green.

## Related Files

- `package.json` (installed TypeScript and tsgo dependencies — no new pin)
- `src/harness/worktree-scope.ts`, `src/integrations/harness/repo-access/principal-scope.ts`
- `.tmp/research/shared-lsp-ast-inventory-1204.md`, `.tmp/research/vendor-remaining-deps-1204.md`

**Related:** `TASK-harness-ast-layer-consumption-research`, `TASK-root-keyed-shared-lsp-ast-instance-registry`, `TASK-harness-agent-lsp-diagnostics`, `epic-harness-integration.md`
