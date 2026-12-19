<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Harness ast-grep CLI complement

**Status:** Not Started
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-harness-integration
**Caveats:** Complement, not replacement; no cross-file reference graph. Root license not fully verified (Context7 verified MIT only for the pyo3 binding); no binary provisioning in this lane; CLI has no generic harness slot yet.

**Summary:**
Add an injected, bounded ast-grep CLI complement for structural search and rewrite of source files. It complements the chosen Serena MCP backend; it is not a Serena replacement and is not exposed to agents in this lane.

**Context:**
Operator decision 2026-12-04 (`.tmp/research/ast-mcp-api-options-1204.md`): keep Serena at MCP level; take ast-grep CLI only as a bounded structural-pattern/rewrite complement; do not adopt the experimental ast-grep MCP server, tree-sitter, Semgrep or ts-morph now. Context7 `/ast-grep/ast-grep.github.io` (queried 2026-12-04) verifies `-p` patterns with metavariables, `-r` rewrites, `-l <language>` and `ast-grep scan --inline-rules`; the same docs call ast-grep-mcp experimental and describe `ast-grep lsp` as diagnostics/code actions, not symbol references. Repo seams: `src/harness/external-tools.ts:26-39,213-252` exposes only read-only `rtk` argv and a fixed lean-ctx tool enum with 64 KiB output / 32 KiB args / 20 s caps (`:54-58`) and no generic CLI slot; `packages/core/src/config/schema/mcp.ts:11-49` and `packages/plugins/core/mcp-bridge/plugin.ts:37-82` are stdio/http + allowlist only; `src/harness/tool-registry.ts:26-141` has four rows with role/catalog gating; `src/assistant/prompt/sections/external-tools.ts:14-31` publishes the catalog. Worktree-only reference seam: `tree/shared-lsp-ast-registry-1204/src/harness/mcp-instance-adapter.ts` (8 items x 2000 chars caps) and `instance-registry.ts` (root+HEAD+toolchain+principal, cap 2, TTL 10 min). Implementation landed worktree-only at `da76d5612` (parent `dde5c987e`) in `tree/ast-grep-cli-complement-1204`: `src/harness/ast-grep-cli.ts` + fake-only test, argv-array executor seam with validation, write gate, typed errors and bounded output; 10 pass / 0 fail plus targeted static gates. The tool is NOT exposed to agents, no full `bun run check` was run, and this ticket carries the remaining contract.

**Acceptance Criteria:**

- [ ] Stateless service with injected executor; no dependency, process spawn, socket or timer in code or tests.
- [ ] Build argv arrays only and validate root/path before invocation; no shell string construction or path escape outside root.
- [ ] Read-only by default; rewrites require an explicit write gate with declared side effects.
- [ ] Typed errors and bounded stdout/stderr (item and char caps, truncation flagged) at the service boundary.
- [ ] Fake-executor tests only: no real binary, network or process; cover invalid root, caps, write gate and error mapping.
- [ ] Any future agent exposure adds a `TOOL_REGISTRY` row + `TOOL_DEFINITIONS` schema entry, plugin role gating and a prompt catalog entry; unadvertised names cannot execute.
- [ ] No experimental ast-grep MCP server added in this lane.
- [ ] `bun run check` green before landing.
- [ ] CHANGELOG only if the user-visible surface changes.

**Related:**
`TASK-vendor-serena-and-wire-mcp-level-backend`, `TASK-harness-ast-layer-consumption-research`, `TASK-harness-agent-lsp-diagnostics`, `.tmp/research/ast-mcp-api-options-1204.md`, `.tmp/research/ast-options-repo-audit-1204.md`, `epic-harness-integration.md`
