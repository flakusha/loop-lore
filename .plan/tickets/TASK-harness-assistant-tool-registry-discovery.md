<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Assistant tool registry, discovery, and minimal-context loader

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-agentic-integration-mcp-acp
**Tags:** harness, assistant, tool-registry, discovery, context-budget
**Summary:** A per-tool metadata registry (`{name, domain, cost, sideEffects, minRole, requiresExternalTools, discoveryOnly}`) that loads a catalog (names + one-line domains) by default and full schemas on demand, plus a `discover_tools` capability and minimal-context loading rules (structure-first).
**Context:** Verified baseline (`.tmp/research/harness-assistant-tooling-plan-2026-11-27.md` Tool availability / Minimal-context rules): opt-in external tools live in `src/harness/external-tools.ts` (`rtk_run`, `ctx_call`, gate `LOOP_LORE_TOOLS=1` exact); role gating in `src/generation/generate-route/tool-gate.ts`; the prompt catalog in `src/assistant/prompt/sections/external-tools.ts` publishes names/domains only (already the catalog pattern); slash commands `/rtk`, `/ctx` reuse the same `ToolDefinition`s (`src/assistant/commands/external-tools.ts`); per-call limits in `src/assistant/capabilities.ts` (default 10s/256MB). Neighbor: `TASK-harness-lean-ctx-tools` owns the MCP wrapper + anchored seam + `ctx_patch` (its AC bullet 5 already wants a domain capability catalog — this ticket is the assistant-side registry/loader that feeds it; do not rebuild the wrapper here). Sibling: `TASK-harness-skills-runtime` owns skill execution; this ticket only adds `discover_skills` (list managed + user skills without inlining bodies — reuse skill loading).
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Acceptance Criteria

- [ ] Tool registry with per-tool metadata `{name, domain, cost, sideEffects, minRole, requiresExternalTools, discoveryOnly}`; default context loads the catalog (names + one-line domains), full schema sent only when the model selects the tool (extends the existing `external-tools.ts` prompt-section pattern, no second convention).
- [ ] `discover_tools`/`list_tools` capability returning tool names filtered by task type and role, so agents expand on demand; scoped subagents inherit a *subset* of the parent registry (read-only by default; write tools require explicit grant, matching capability tags in `src/assistant/capabilities.ts`).
- [ ] `discover_skills` lists managed + user skills without inlining bodies (reuse skill loading; no new skill runtime).
- [ ] Minimal-context rules enforced in prompt + tool gating: structure discovery first (`ctx_tree`/`ctx_glob`/`ctx_callgraph` before `ctx_read`/grep; rtk `status`/`ls`/`tree` before `read`/`grep`); full file reads only when structure is insufficient; existing output caps kept (64KiB external, 4MiB exec tail).
- [ ] Unit tests for registry filtering (role/task-type), subset inheritance for subagents, and catalog-vs-schema loading; no new deps (stdlib only where a helper is needed).

## Related Files

- `src/harness/external-tools.ts`, `src/generation/generate-route/tool-gate.ts`
- `src/assistant/prompt/sections/external-tools.ts`, `src/assistant/commands/external-tools.ts`, `src/assistant/capabilities.ts`
- `TASK-harness-lean-ctx-tools` (MCP wrapper + anchored seam; catalog consumer), `TASK-harness-skills-runtime` (skill execution)

*Sync pending: no git issue yet — register via `giwt ticket` / `bun run plan:sync`.*
