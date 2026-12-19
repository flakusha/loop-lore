<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Harness AST-layer consumption research

**Status:** Not Started

**Priority:** Medium
**Effort:** Small
**Epic:** epic-harness-integration
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Research ticket: Serena vs ast-grep-mcp (vs own LSP backend) for agent-facing AST/symbol tools, with the license verdict FIRST. No code — a decision doc with a consumption recommendation.

**Verdict (2026-12-04):**

Scoped dependency research is recorded in `.tmp/research/vendor-remaining-deps-1204.md`:
no new vendor pin for sqlite (Bun `bun:sqlite` is the sole DB driver) or for AST tooling —
reuse the installed TypeScript compiler API, probe tsgo `unstable/ast` before adoption, and
keep `@typescript-eslint/parser` / `@babel/parser` as package.json concerns.
`sd-server`/`blender`/`python3` remain PATH/override-only. Serena's license flag and
ast-grep provisioning (`[[vendor.<name>.built]]`, needing a verified asset URL + SHA-256)
remain operator decisions. Status and acceptance boxes are unchanged.

**Context:**

Verified 2026-12-03 (parent research §4): agents get `rg`/`grep` via `rtk_run` — no ast-grep/tree-sitter/comby in scripts or the agent surface. LSP is editor-only; harness never calls it. External pattern (websearch 2026-12-03): everyone stopped giving agents raw grep — Serena (~31k stars, drives real language servers: find-symbol/outline/references over MCP, 40+ langs), `ast-grep/ast-grep-mcp` (MIT, pattern search/replace as tools), xerjj/rywalker comparisons. LICENSE FLAG: a JP writeup notes Serena v2 GPL-ification — verify against REUSE/SPDX policy (loop-lore is LGPL-3.0-or-later) before any vendoring; stdio-spawn keeps it at arm-s length but the verdict must be explicit. `TASK-harness-lean-ctx-tools` (Not Started) already carries a "Serena analogue documented" AC — this research feeds it, it does not replace it.

**Verdict (2026-12-04):** Operator directive — vendoring Serena raises no license issue; the earlier v2 GPL-ification flag is superseded for this decision, and no independent SPDX/REUSE verification is claimed. Recommended transport is MCP level: reuse the `[mcp.servers.<name>]` allowlist and the existing MCP bridge, with a root-keyed shared client via `TASK-root-keyed-shared-lsp-ast-instance-registry`. API-level embedding is rejected as a second runtime/bridge with per-agent state, revisited only if MCP cannot expose a needed capability. See `.tmp/research/serena-integration-decision-1204.md` and `TASK-vendor-serena-and-wire-mcp-level-backend`. Generic MCP-level backend seam landed worktree-only at `753e3d120` (`src/harness/mcp-instance-adapter.ts` + test, fakes only).

**Acceptance Criteria:**

- [ ] Decision doc (research note under `.tmp/research/`, filename-dated): Serena vs ast-grep-mcp vs own-LSP-backend, with per-option license verdict (REUSE/SPDX-compatible or not, and why), token-cost argument, and transport shape (stdio spawn, allowlist-per-server as in `[mcp.servers.*]`).
- [ ] Explicit REUSE clearance line for the recommended option (compatible / arm-s-length-only / rejected).
- [ ] Consumption sketch: which tools the agent gets (find-symbol, outline, references minimum) and what stays out (write/edit ops until the wrapper ticket lands).
- [ ] No code, no dependency, no config changes — verdicts only; implementation is a follow-up ticket.
- [ ] Verdict must state the no-new-pin path (installed TypeScript compiler API, tsgo probe) and the registry key: canonical root + HEAD + toolchain; unsaved-buffer overlays stay out of any shared cache.

## Related Files


git issue: ee4cc8f

- `packages/core/src/config/schema/mcp.ts` (allowlist-per-server shape to reuse)
- `src/harness/external-tools.ts` (registration pattern to follow)

**Related:** `.tmp/research/harness-capabilities-pre-promotion-2026-12-03.md` (§4.2–4.3), `TASK-harness-lean-ctx-tools`, `TASK-harness-mcp-client-wrapper`, `TASK-root-keyed-shared-lsp-ast-instance-registry`, `epic-harness-integration.md`, `TASK-vendor-serena-and-wire-mcp-level-backend`
