<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Vendor Serena and wire MCP-level backend

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**
Vendor Serena (operator: no license issue) and expose it via `[mcp.servers.serena]` through the existing MCP bridge, not API embedding.

**Context:**
Operator directive 2026-12-04: vendoring Serena raises no license issue; recorded as authoritative, no independent SPDX/REUSE verification claimed. Decision note: `.tmp/research/serena-integration-decision-1204.md`. Repo evidence: `packages/core/src/config/schema/mcp.ts:22-49` (`allowlist` per `[mcp.servers.<name>]`), `packages/plugins/core/mcp-bridge/plugin.ts:37-82` (connect, `tools/list`, allowlist filter, collision skip, `registerTool`), `src/integrations/mcp/client.ts` (stdio/http transports, injected fake seams, `mcpToolToDefinition`, `toolErrorResult`), `src/harness/tool-registry.ts` (`filterRegistry`, `subagentSubset`). Context7 `/oraios/serena` verified the stdio MCP server (`serena start-mcp-server`) and `find_symbol`/`find_referencing_symbols` names; exact names still need confirmation.

**Implementation seam (2026-12-04):** Generic MCP-level adapter landed worktree-only at `753e3d120` in `tree/shared-lsp-ast-registry-1204` (`src/harness/mcp-instance-adapter.ts` + test; registry-owned client promise per root+HEAD+toolchain+principal, fakes only). Serena itself is NOT vendored or wired; vendor identity/config/allowlist ACs stay open.

**Acceptance Criteria:**

- [ ] Add a vendor/manifest entry only with verified source URL, rev/SHA and version; do not invent asset identity. No API embedding or second runtime/bridge.
- [ ] Serena tools reach the harness through `McpClient`/`mcpToolToDefinition` + `registerTool`; names come from config/allowlist, not hardcoded in `src/`; read-only tools only until a separate write wrapper lands.
- [ ] Client acquisition uses the root-keyed shared registry (`acquire`/release, canonical root+HEAD+toolchain+principal); no per-agent process; idle TTL 10 min, cap 2, leases outlast local inference turns.
- [ ] Tests use injected MCP fakes only: no real inference, no spawned server, no network; role/write gating covered via `filterRegistry`/`subagentSubset`.
- [ ] `bun run check` green.

**Related:**
`TASK-root-keyed-shared-lsp-ast-instance-registry`, `TASK-agent-lsp-diagnostics-via-root-instance-adapter`, `TASK-harness-ast-layer-consumption-research`, `.tmp/research/serena-integration-decision-1204.md`, `epic-harness-integration.md`
