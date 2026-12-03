<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Assistant tool registry, discovery, and minimal-context loader

**Status:** In Progress
**Priority:** medium
**Effort:** Medium
**Epic:** epic-agentic-integration-mcp-acp
**Tags:** harness, assistant, tool-registry, discovery, context-budget
**Summary:** A per-tool metadata registry (`{name, domain, cost, sideEffects, minRole, requiresExternalTools, discoveryOnly}`) that loads a catalog (names + one-line domains) by default and full schemas on demand, plus a `discover_tools` capability and minimal-context loading rules (structure-first).
**Context:** Verified baseline (`.tmp/research/harness-assistant-tooling-plan-2026-11-27.md` Tool availability / Minimal-context rules): opt-in external tools live in `src/harness/external-tools.ts` (`rtk_run`, `ctx_call`, gate `LOOP_LORE_TOOLS=1` exact); role gating in `src/generation/generate-route/tool-gate.ts`; the prompt catalog in `src/assistant/prompt/sections/external-tools.ts` publishes names/domains only (already the catalog pattern); slash commands `/rtk`, `/ctx` reuse the same `ToolDefinition`s (`src/assistant/commands/external-tools.ts`); per-call limits in `src/assistant/capabilities.ts` (default 10s/256MB). Neighbor: `TASK-harness-lean-ctx-tools` owns the MCP wrapper + anchored seam + `ctx_patch` (its AC bullet 5 already wants a domain capability catalog — this ticket is the assistant-side registry/loader that feeds it; do not rebuild the wrapper here). Sibling: `TASK-harness-skills-runtime` owns skill execution; this ticket only adds `discover_skills` (list managed + user skills without inlining bodies — reuse skill loading).
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Acceptance Criteria

- [x] Tool registry with per-tool metadata `{name, domain, cost, sideEffects, minRole, requiresExternalTools, discoveryOnly}`; default context loads the catalog (names + one-line domains), full schema sent only when the model selects the tool (extends the existing `external-tools.ts` prompt-section pattern, no second convention).
- [x] `discover_tools`/`list_tools` capability returning tool names filtered by task type and role, so agents expand on demand; scoped subagents inherit a *subset* of the parent registry (read-only by default; write tools require explicit grant, matching capability tags in `src/assistant/capabilities.ts`).
- [ ] `discover_skills` lists managed + user skills without inlining bodies (reuse skill loading; no new skill runtime).
- [ ] Minimal-context rules enforced in prompt + tool gating: structure discovery first (`ctx_tree`/`ctx_glob`/`ctx_callgraph` before `ctx_read`/grep; rtk `status`/`ls`/`tree` before `read`/`grep`); full file reads only when structure is insufficient; existing output caps kept (64KiB external, 4MiB exec tail).
- [x] Unit tests for registry filtering (role/task-type), subset inheritance for subagents, and catalog-vs-schema loading; no new deps (stdlib only where a helper is needed).

## Status Notes

Implementation: new `src/harness/tool-registry.ts` — `TOOL_REGISTRY` with the exact metadata contract; `filterRegistry({role, taskType, allowWrite})` (unknown roles rank lowest = guest, never highest); `catalogLines` (names + domains + cost/side-effects/min-role labels, no schemas); `schemaFor(name)` materializes the full JSON schema for ONE selected tool from the existing registered `ToolDefinition`s; `subagentSubset(allowWrite=false)` returns the read-only subset and widens only on an explicit grant. The registry reads the capability-tag POLICY semantics from `src/assistant/capabilities.ts` (`read-*` allow / `write-*` review mirror the `sideEffects` split) but does not edit that file (owned by an in-flight lane). The prompt section (`src/assistant/prompt/sections/external-tools.ts`) now emits the generated catalog plus minimal-context guidance (structure discovery before full reads) — the full-schema-on-selection provider path stays the existing `src/generation/generate-route/tool-gate.ts` role gate, untouched (no AC required editing it; the file was also outside the reserved union, so skipping was a design choice, not a constraint). `discover_tools` ships as the `/tools` chat command in `src/assistant/commands/external-tools.ts`: default = role-filtered catalog, one named tool = its full schema; registered opt-in like `/rtk`//`/ctx`.

Unticked ACs and why:
- `discover_skills` — the skill runtime is TASK-harness-skills-runtime (Not Started); listing skills without inlining bodies has no loader to reuse yet, so it would be a stub.
- Minimal-context rule ENFORCEMENT in tool gating — the prompt side is in (guidance line); the gating side lives in the reserved/in-flight tool-gate + loop-state files (jscpd-design-cut owns loop-state.ts/non-stream.ts/stream-to-client.ts), so enforcing order-of-use there is that lane's surface; output caps (64KiB external) are unchanged and still pinned by the external-tools tests.


git issue: 15d17e4

Tests: `src/harness/tool-registry.test.ts` (14) — metadata contract shape, role/task-type/write filtering, unknown-role lowest-rank, catalog lines carry no schemas, schemaFor on-demand, read-only subagent subset + explicit grant; `src/assistant/commands/external-tools.test.ts` + prompt-section tests stay green (24 pass / 0 fail across the three files).

## Related Files

- `src/harness/external-tools.ts`, `src/generation/generate-route/tool-gate.ts`
- `src/assistant/prompt/sections/external-tools.ts`, `src/assistant/commands/external-tools.ts`, `src/assistant/capabilities.ts`
- `TASK-harness-lean-ctx-tools` (MCP wrapper + anchored seam; catalog consumer), `TASK-harness-skills-runtime` (skill execution)

*Sync pending: no git issue yet — register via `giwt ticket` / `bun run plan:sync`.*
