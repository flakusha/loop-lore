<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness: promote web_search and sandbox_run as opt-in harness tools

**Status:** In Progress
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Expose `web_search` (delegate to MCP rivalsearchmcp/context7) and `sandbox_run` (delegate to context-mode `ctx_execute`) as harness tools behind `LOOP_LORE_EXTERNAL_TOOLS=1`, with role gating. No new dependencies.

**Context:**

Today `mcp__rivalsearchmcp_web_search` et al. are MCP tools, not loop-lore harness tools — no loop-lore-native web search tool is registered — and the harness has no native sandbox tool while context-mode `ctx_execute` provides sandboxed code execution. Both ship only behind the existing opt-in env flag (`externalToolsEnabled` checks the exact value `"1"`; production chat servers do not expose file editing — correct posture, keep it). Registration rides the existing plugin registry (`registerTool`), execution reuses `runExternal` argv-only spawn with scrubbed env, timeout + kill, and capped output. Role gating via `filterRegistry` applies: write tools filtered unless `allowWrite`, subagents get the read-only subset.

**Acceptance Criteria:**

- [x] `web_search` and `sandbox_run` registered only when `LOOP_LORE_EXTERNAL_TOOLS=1`; absent otherwise (no prompt/registry surface change when off).
- [x] Both delegate to the existing MCP mounts (no reimplementation, no new dependency).
- [x] `filterRegistry` role gating enforced; `web_search` is read-only (subagents inherit it), `sandbox_run` is write-classified because `ctx_execute` runs code, so a subagent needs an explicit write grant.
- [x] Tests cover flag-off absence, flag-on registration, and role-gate filtering.
- [x] Docs note the opt-in posture and the delegation targets.

## Related Files

- `src/harness/external-tools.ts` (`rtk_run`/`ctx_call` registration pattern to follow)
- `src/harness/tool-registry.ts` (`filterRegistry` role gating)

**Related:** `.tmp/research/harness-toolcall-improvement-review-2026-12-03.md` (§4, §7.3), `epic-harness-integration.md` (§6 RTK/lean-ctx seam, §13 sandbox production item), `epic-external-harness-acp.md` (MCP transport neighbor)
