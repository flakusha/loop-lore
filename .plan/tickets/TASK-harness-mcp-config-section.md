<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: MCP config section ([mcp.servers.*]) — consume at runtime

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Epic:** epic-harness-integration
**Depends on:** `TASK-harness-mcp-client-wrapper`
**Related:** docs/meta/research/harness-mcp-wiring.md

**Summary:**

Consumption wiring only — the declarative schema SHIPPED, so this ticket no longer builds it. Shaped like omp's `mcp.json`: `loadConfig()` round-trips stdio and http entries, `validate()` rejects a server with both `command` and `url` or neither, `enabled = false` keeps a server out of the registry.

**Context:**

SUPERSEDED 2026-12-03 per pre-promotion research (`.tmp/research/harness-capabilities-pre-promotion-2026-12-03.md` §4.1): the schema SHIPPED at `packages/core/src/config/schema/mcp.ts` (`McpConfig`/`McpServerEntry`/`MCP_TRANSPORTS`) with `validateMcpConfig` in `packages/core/src/config/sections/mcp.ts` (defaults `enabled: false, servers: {}`). No consumer in `src/` reads `config.mcp` — configured servers never reach the turn loop. Remaining work is startup wiring only. Original premise kept below for provenance: the config schema generator + class layers already exist for every other section (`src/config/schema/*`, `src/config/schema-class/*` with `envMap()` + JSON Schema generation); an MCP section is one more module in that pattern, not a new loader. Operators need one declarative surface before any MCP tool can be configured in production.

**Acceptance Criteria:**

- [x] `McpConfig` type + defaults + validation SHIPPED (see Context) — no new schema work
- [ ] Startup wiring: enabled servers spawn via the wrapper from `TASK-harness-mcp-client-wrapper`; master `enabled: false` (or per-server `enabled: false`) registers nothing — no partial registration
- [x] Per-server `allowlist` (empty/absent exports no tools) enforced at registration — Evidence 2026-12-16: empty allowlist skipped and allowlist membership gated at registration (`packages/plugins/core/mcp-bridge/plugin.ts:createMcpBridgePlugin.onLoad`); registry rows limited to allowlisted tools (`src/integrations/mcp/client.ts:mcpRegistryEntries`); per-call server resolution requires the allowlist (`src/harness/web-tools.ts:resolveSearchServer`)
- [ ] `configs/config.mcp.example.toml` example committed (check; add if missing)
- [x] Unit tests: disabled-server skip, allowlist filtering, both transport shapes — Evidence 2026-12-16: disabled/no-allowlist connects nothing and allowlisted tools register (`src/integrations/mcp/client.test.ts:createMcpBridgePlugin`); both transport shapes built (`client.test.ts:transportFor`); delegation coverage (`src/harness/web-tools.test.ts:web_search delegation`)
- [ ] `bun run check` green

## Technical Notes

- OAuth 2.1 discovery/PKCE stays out (headers-only) until a real remote server needs it — doc §Deliberately skipped.


git issue: ac90abc
