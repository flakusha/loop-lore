<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# FEAT: Tool catalog freeze and reroute map

**Status:** In Progress
**Priority:** Medium
**Effort:** Medium
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** One versioned tool-catalog artifact for `rtk_run`, `ctx_call` and the dispatch targets, hashed into the prompt, transcripts and SFT rows, plus the reroute map that turns a model-emitted call into an executor invocation with a typed unknown-tool failure instead of a silent fallback.

**Context:**

The discovery loop needs the small model to pick from a frozen surface, and
`rtk_run` / `ctx_call` are the first-class tools that surface is built for.
Today the MCP wrapper is ticketed (`TASK-harness-lean-ctx-tools`) but nothing
defines *which* names the model may pick, what their schemas are, or how those
names reach an executor after the model answers. Evidence:
`src/harness/external-tools.ts`, `src/assistant/prompt/sections/external-tools.ts`,
`src/generation/generate-route/tool-execution.ts`, `src/plugins/{types,registry,tool-executor}.ts`.
Honkbox side: `.tmp/research/tool-routing-rotation-gaps-2026-11-30.md` §1.3 and
`TASK-tool-grammar-tier-routing` (honkbox issue 7f1dcdc) constrains generation to
the selected tool's schema and reports the catalog hash — it depends on this
artifact existing and being stable.

## Change

- Catalog module: one authored source (JSON/YAML) compiled to a typed artifact;
  `sha256` over canonicalized entries (names + descriptions + schemas +
  executor ids), stable across restarts and key order.

- Prompt section renders from the artifact only and stamps the hash in the
  transcript record; SFT export rows carry the same hash.

- Reroute map: `name -> executor` with the argument translation each executor
  needs (`rtk_run` takes an argv array; `ctx_call` takes a tool name + JSON
  args; dispatch targets keep their existing shape).

- Unknown or stale name: typed tool-error result re-injected into the
  conversation so the model can recover; never a shell call, never a silent
  no-op.

- Contract tests for canonicalization, rename-changes-hash, reroute 1:1, and
  unknown-name failure.

**Acceptance Criteria:**

- [x] The same catalog content hashes identically across restarts and entry
      order; renaming or editing any entry changes the hash.

- [ ] Prompt, transcript and SFT row carry the identical hash for one fixture.
      Prompt and transcript are stamped end to end; SFT rows wait on the unbuilt export layer (`64d38ce`) — `toolCatalogStamp()` is the shared contract. Flagged for operator.
- [x] `rtk_run` argv array and `ctx_call` name+args reach their executors 1:1;
      an unknown name yields a typed error turn with no execution.

- [x] Execution still flows through `executeToolCalls()` — no second execution
      path or per-route fork.

- [x] Unit tests cover canonicalization, hash change, reroute mapping and the
      unknown-name path; no model or network required.

## Policy decisions (boring defaults, operator review requested)

- **Hash scheme:** sha256 over canonical JSON — object keys sorted, catalog
  entries sorted by name — of the full row (name, description, parameters,
  executor id plus registry metadata), version `1`. `TOOL_REGISTRY` plus the
  registered `ToolDefinition` schemas is the authored TS source; no JSON/YAML
  config file or generated artifact, so restarts cannot drift.

- **Stamp location:** one `toolCatalogStamp()` helper feeds the prompt line,
  `messages.metadata.tool_catalog` on generated assistant rows (insert and
  smart-regen `json_set`) and on tool-result rows, and the typed unknown-tool
  error. No SFT exporter exists on dev (`TASK-DATASET-EXPORT-LAYER-SFT-DPO-IMAGE-AUDIO`
  is a Not Started placeholder), so there is no SFT row to stamp today; that
  exporter should consume the same helper when it is built. Residual flagged.

- **Reroute and translation:** identity — each registered `ToolDefinition`
  already owns its argument contract (`rtk_run` argv array, `ctx_call`
  name+args), so params pass through unchanged; the map resolves model-visible
  names to executor ids. Dispatch targets keep their existing shapes. Unknown
  or stale names return `{ code: "unknown_tool", tool, tool_catalog }` before
  any handler call, through `executeToolCalls()` only.

## Out of scope

MCP client transport (`TASK-harness-lean-ctx-tools`), sandboxing
(`TASK-harness-tool-sandbox`), model training, adding new tools.

## Links

- honkbox: `.tmp/research/tool-routing-rotation-gaps-2026-11-30.md` §1.2-§1.3;
  `TASK-tool-grammar-tier-routing` (issue 7f1dcdc),
  `TASK-toolcall-adapter-provenance` (issue fde5e8f).

- loop-lore: `TASK-harness-lean-ctx-tools` (issue 9ab6eea),
  `TASK-harness-assistant-tool-registry-discovery`,
  `TASK-DATASET-EXPORT-LAYER-SFT-DPO-IMAGE-AUDIO` (issue 64d38ce).

git issue: bb9ea34

