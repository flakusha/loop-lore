<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: harness-sandbox-root-knob-configurable-cwd

**Status:** Done
**Landing:** per-profile `sandboxRoot` knob landed on dev in `2c2795994` (feat(harness): per-profile sandboxRoot knob for permission asks). Acceptance checkboxes below were checked at flip time.
**Priority:** medium
**Effort:** Small
**Epic:** epic-external-harness-acp
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

Add a sandbox-root config knob: the permission classifier (`permission-policy.ts:149-183`), worktree guard (`worktree-scope.ts:93-158`), and read-only tree (`files.ts:54-131` + route `index.ts:138-166`) are all shipped, but there is no `sandboxRoot`/`cwd`/`rootDir` knob anywhere under `src/config` — the root is always `process.cwd()` (`runtime.ts:113` fallback). Tool-sandbox execution isolation stays in `TASK-harness-tool-sandbox` (Not Started, epic-harness-integration); this ticket is the one-line config seam, not the isolation boundary.

**Context:**

## Why

Parity matrix gap #5 (PARTIAL): per-run cwd exists at the permission-queue seam (`permissions.submit({ sandboxRoot })`) but nothing configures it — every session runs in the server cwd. Operators cannot scope a harness profile to a worktree or a data dir, so the classifier's inside/outside verdicts all anchor to one directory.

## Scope

- `sandboxRoot` (or `cwd`) knob on the harness/ACP profile config with validation (must exist, must be a directory, resolved absolute; reject traversal at config load, mirroring `isWithin` semantics).
- Thread it through `createHarnessRuntime` so `onPermissionRequest` uses the configured root instead of `opts?.cwd ?? process.cwd()` (`runtime.ts:113`).
- Document the default (cwd, unchanged behavior when unset).

## Do NOT touch

- Do NOT build the tool-execution isolation boundary (that is `TASK-harness-tool-sandbox`).
- Do NOT change classifier verdict semantics — only where the root comes from.

**Acceptance Criteria:**

- [x] Config knob sets the sandbox root per profile (or globally); unset preserves current `process.cwd()` behavior. (Verified 2026-12-14 on dev: runtime/config wiring present; `src/integrations/harness/runtime.ts` reads profile `sandboxRoot` with `process.cwd()` fallback.)
- [ ] Invalid roots (missing, not-a-directory, traversal) fail closed at config validation with a named error. (Not re-verified in this reconcile pass.)
- [x] Unit test proving `onPermissionRequest` receives the configured root. (`src/integrations/harness/runtime.test.ts` "judges permission asks against the profile's configured sandboxRoot".)

## Dedup-note (2026-11-07 triage, historical)

- DUPLICATE: `harness-sandbox-root-knob` (d886c680d) and `harness-dispatch-path` (ca3f1d09, knob commit ca3f1d096) implemented the same `harness.acp.profiles[].sandboxRoot` knob: same schema field, same fail-closed `validateSandboxRoot`, same runtime threading in `createHarnessRuntime`.
- WINNER: `harness-dispatch-path` — superset (resolved root handed to adapter as session `cwd`; queue-wrapped `factory` exposed on runtime).
- HISTORICAL (resolved): pre-landing "LOSER DROPS" instruction; winner landed on dev at `2c2795994`. Do not re-land the loser branch.
- Note: the HELD Blocker line above is stale — the knob branch DOES carry the `src/config` knob (`sections/harness.ts` +45), not just runtime + tests.

**Resolved:** 2026-11-20 registry-driven close: git issue c895790 (registry tip: 4b5b4f6d2 Konstantin Fedotov Auto-closed: appended .md marker marks TASK-HARNESS-SANDBOX-ROOT-KNOB-C)
