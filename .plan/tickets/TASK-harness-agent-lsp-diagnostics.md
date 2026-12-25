<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness agent LSP diagnostics

**Status:** Not Started

**Priority:** Medium
**Effort:** Medium
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Consume an LSP backend (own server or the Serena-recommended one from the AST research ticket) for agent-facing go-to-def / references / diagnostics tools. The inbound completion server stays editor-only.

**Context:**

Verified 2026-12-03 (parent research §4.1): `src/integrations/lsp/` (initialize/didOpen/completion, token-gated, `bin/loop-lore-lsp.ts`) serves editors; the harness never calls LSP, so agents have no diagnostics, no go-to-definition, no find-references. This is the write-side complement to the AST read-side: diagnostics let the agent verify its own edits without a full `bun run check` round-trip. Depends on the AST-layer verdict for backend choice (own LSP extension vs Serena-backed), not on the MCP client wrapper shape — reuse `registerTool` + `filterRegistry` role gating like every other tool.

**Acceptance Criteria:**

- [ ] Agent-callable tools for at least: go-to-definition, find-references, and file diagnostics; read-only, subagent-inheritable (`sideEffects: "none"`).
- [ ] Backend choice follows the AST research verdict; no second LSP server implementation if Serena already drives one.
- [ ] Tokens bounded: location-lists capped, diagnostics per-file (no workspace dump); caps stated in the tool descriptions.
- [ ] Unit tests: definition/reference round-trip on a fixture, diagnostics parse, role-gate filtering.
- [ ] `bun run check` green.
- [ ] Root-keyed sharing: all tools acquire instances by canonical root + HEAD + toolchain + principal; per-agent document overlays stay private and unsaved buffers are never shared.

## Related Files

git issue: e6d10fc


- `src/integrations/lsp/` (protocol/handler — extend, do not fork for agent use)
- `src/harness/tool-registry.ts` (`filterRegistry`, `subagentSubset`)

**Related:** `.tmp/research/harness-capabilities-pre-promotion-2026-12-03.md` (§4.1, §4.3.3), `TASK-harness-ast-layer-consumption-research` (backend verdict first), `TASK-root-keyed-shared-lsp-ast-instance-registry`, `epic-harness-integration.md`
