<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: Config surface manifest and drift gate

**Type:** TASK
**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Epic:** epic-contract-and-config-tooling
**Created:** 2026-12-05
**Updated:** 2026-12-05
**Author:** config-parity-1205 lane
**Branch:** config-parity-1205
**Tags:** config, manifest, drift, automation
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** One machine-readable manifest of canonical config keys with a per-surface disposition (`web`, `tui`, `harness`, `egui`: `supported` / `read_only` / `local_only` / `not_applicable` / `deferred` + reason/owner), plus a low-noise check that fails on unclassified new keys and stale entries. This is the umbrella contract for the follow-up tickets; it does not implement any surface.

**Context:** Three research passes on 2026-12-05 found the same root problem from different angles: the canonical schema advertises far more configuration than any UI exposes, and nothing records which omissions are intentional. Web has a read-only schema catalog plus a narrow editable map (`EDITABLE_KEY_MAP`, `STANDALONE_KEYS`); TUI reads only `tui.enabled`/`sessionToken`/`sendTimeoutMs`; harness profiles are file-only; egui has no config UI. Existing `schemas:check` verifies generated schema freshness but explicitly does not verify config-menu key maps, settings allowlist/UI fields, or admin panel coverage. Filing branch is `config-parity-1205` (filing only; implementation is unclaimed).

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] A manifest (JSON or TS data owned by the check code) enumerates canonical config keys derived from `buildAdminConfigMenu()` / `sectionMetas`, with a disposition for each of `web`, `tui`, `harness`, `egui`.
- [ ] `deferred` and `not_applicable` dispositions carry a reason and an owner; `local_only` browser/handoff keys are listed separately and are never represented as server config paths.
- [ ] A check script fails when a canonical key has no disposition, when the manifest references an unknown key/path, or when a declared source path no longer exists.
- [ ] The check passes on the current baseline after the initial reconciliation, emits an actionable diff, and is wired to a named script; inclusion in the blocking aggregate is a separate explicit decision after the baseline is green.
- [ ] The manifest stores key names, paths and classifications only — never values, tokens or secrets.

git issue: 5faec98

- [ ] One short doc note states the difference between file-config/restart-required, admin live override, and client-local state; no new config namespace is introduced.

## Evidence

- `.tmp/research/web-frontend-configurability-parity-2026-12-05.md:68-77` (implied-configurability gaps), `:89-141` (manifest proposals and acceptance criteria), `:143-154` (prior art that does not cover UI parity).
- `.tmp/research/tui-harness-frontend-configurability-parity-2026-12-05.md:106-148` (manifest + check proposal, fail-closed classification, no secrets).
- `.tmp/research/egui-next-web-frontend-config-parity-plan-2026-12-05.md:105-113` (parity contract: canonical schema, per-surface disposition, local-only separation), `:123-146` (minimal check shape).
- `packages/core/src/config/sections/menu.ts`, `menu-data.ts`; `scripts/check-schemas.ts` (schema freshness only).

## Related

- `TASK-config-menu-editability-catalog-contract.md`, `TASK-three-config-plane-drift-contract.md`, `TASK-settings-api-only-keys-ui-parity.md`, `TASK-config-parity-secret-non-exposure.md`.
- Downstream contract consumer: `IDEA-egui-config-parity-contract-m0-m3.md` (M0 classification, M3 gate).

## Non-goals

- No config schema changes, no new config section or namespace, no UI implementation, no egui code.
- No automatic semantic classification of UI behavior; dispositions are hand-reviewed.
- Not a replacement for `schemas:check` or the conformance-vector gates.