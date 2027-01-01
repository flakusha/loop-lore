<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: MCP tool-call audit + invocation records

**Status:** Not Started
**Priority:** high
**Effort:** Medium
**Epic:** epic-harness-integration
**Depends on:** `TASK-harness-mcp-client-wrapper`
**Related:** docs/meta/research/harness-mcp-wiring.md, TASK-harness-mcp-server-surface.md

**Summary:**

Every tool invocation (MCP or native) writes an audit row attributed to its parent generation run. Key trap, verified in the research doc: `HarnessRunRecord.tools` records the tools OFFERED to the model (populated from `req.tools` at the egress seam, `call-with-failover.ts:43,66`), not the tools INVOKED — a name appearing in `tools` is not an invocation record.

**Context:**

External-runtime tool calls are the one class of invocation with no audit trail today; the IDEA-level requirement is "every invocation audited". `memory_audit_log` cannot hold a non-memory tool, so this needs a generic audit table (or an `AuditLogEntry` extension), plus attribution plumbing so the row lands on the harness run.

**Acceptance Criteria:**

- [ ] Each `tools/call` writes one audit row (generic audit table or `AuditLogEntry` extension — decision recorded); timestamp, tool name, caller identity, parent run id — **seam landed 2027-01-01** (`McpCallAuditSink` + `McpCallAuditEntry` in `src/harness/mcp-instance-adapter.ts`, `runId` on `McpQueryParams`); persistent table + default writer still open (needs a migration — lane-owned elsewhere, see Resolution)
- [ ] Row is attributed to the parent generation run so it surfaces in the harness exec log / query surface — attribution fields present (`runId`, `callerId` = registry principal); exec-log/query surfacing still open with the table
- [x] Audit-write failure never fails the tool call (best-effort, logged once — same posture as the exec-log append)
- [x] Test proves `tools` (offered) ≠ invocation rows (invoked): a run offering 3 tools and invoking 1 writes exactly 1 audit row
- [ ] `bun run check` green


## Resolution (2027-01-01)

PARTIAL — lane beyond-0101b-A. Stale-check: no audit rows exist today (`memory_audit_log` is memory-only: `src/memory/audit.ts` `AuditLogEntry.action` is the memory lifecycle enum; `HarnessRunRecord.tools` remains offered-not-invoked). Landed the invocation seam in the one owned MCP call site:

- `src/harness/mcp-instance-adapter.ts`: `McpCallAuditSink` option + `McpCallAuditEntry {tool, callerId, runId?, timestamp}`; `McpQueryParams.runId` for parent-run attribution. The sink fires only after `client.callTool` actually runs (denied/connect-failed/call-failed write nothing), and a throwing/rejecting sink is swallowed — the call result is unaffected.
- `src/harness/mcp-instance-adapter.test.ts`: allowlist of 3 offered tools, 1 invoked → exactly 1 row with tool/caller/runId/timestamp; denied tool → 0 rows; throwing sink → call still `ok:true`.

Residual (keeps ticket open): (1) persistent generic audit table — needs a new migration + schema regen, outside this lane's owned paths (migrations are lane C's); decision recorded here: **new generic table, not a `memory_audit_log` extension** (its `action` enum + trigger guards are memory-lifecycle-specific). (2) Wire the default sink writing that table, and pass `runId` from the generation-run callers (the adapter currently has no production caller — only tests construct it). (3) Other `tools/call` sites outside owned paths (`src/integrations/mcp/client.ts` `callTool`, `src/harness/web-tools.ts`) need the same seam. (4) Surface rows in the harness exec log / query API once persisted. Suggested form for the table writer once the migration lands: `recordMcpCallAudit(db, entry)` mirroring `recordAuditLog`'s never-throw posture in `src/memory/audit.ts:148-172`.## Technical Notes

- The offered-vs-invoked distinction is the whole reason this ticket exists separately from the exec log; the doc's caveat at :235-239 is the ground truth.


git issue: 1710a00
