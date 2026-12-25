<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: ACP grouped config options and inbound effort

**Status:** Not Started

**Priority:** Medium

**Effort:** Medium

**Epic:** epic-harness-integration

**Caveats:** migration: inbound effort needs an `acp_sessions.effort` column — coordinate the slot with `TASK-harness-db-tables`' writer migration batch, one migration owner; security: config-option values are provider-supplied strings, validate against the advertised groups before applying.

**Summary:**

Read grouped `SessionConfigSelectGroup[]` options from ACP providers instead of dropping them, and accept inbound effort selection via `session/set_config_option`.

**Context:**

Audit `.tmp/research/harness-omp-to-lolo-migration-2026-12-12.md` (§1 ACP row, §3.11): grouped model options are dropped outbound (A-04); inbound `set_config_option` is absent (outbound counterpart shipped at `src/integrations/harness/generic-acp.ts:244-266`). Dedup: `TASK-acp-stdio-server-over-existing-chat-sessions` already carries the inbound `session/set_config_option` residual explicitly — this ticket owns the grouped-options read + effort column; link, do not duplicate that residual's server-method work. MCP client capabilities `{}` stays out of scope until a consumer exists.

**Acceptance Criteria:**

- [ ] Grouped config options parsed and surfaced to profile/model selection; ungrouped providers unchanged.
- [ ] Inbound `session/set_config_option` effort case applies only advertised values; unknown config id refused.
- [ ] `acp_sessions.effort` migration (if needed) registered in the shared migration batch; roundtrip green.
- [ ] Tests against a grouped-options fixture provider. `bun run check` green.


git issue: 6b0634e

## Related Files

- `src/integrations/harness/generic-acp.ts:244-266`, `src/integrations/acp/agent-server.ts`
- `TASK-acp-stdio-server-over-existing-chat-sessions.md` (residual owner for the server method)

**Related:** `TASK-acp-stdio-server-over-existing-chat-sessions.md`, `.tmp/research/harness-omp-to-lolo-migration-2026-12-12.md` (§3.11)
