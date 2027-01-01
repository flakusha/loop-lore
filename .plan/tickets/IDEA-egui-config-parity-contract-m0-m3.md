<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# IDEA: egui config parity contract M0 M3

**Type:** IDEA
**Status:** Not Started
**Priority:** low
**Effort:** Small
**Epic:** epic-experimental-egui-frontend
**Created:** 2026-12-05
**Updated:** 2026-12-05
**Author:** config-parity-1205 lane
**Branch:** config-parity-1205
**Tags:** egui, config-parity, planning, contract
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:** Low-priority follow-up to the egui plan: record the contract work only — M0 (config-surface matrix classification), M3 (drift gate), and one conditional settings-parity slice if the product explicitly pulls it. No egui implementation is in scope.

**Context:** The 2026-12-05 egui plan recommends keeping egui experimental, opt-in and non-default, with `frontend.mode` unchanged. It proposes a manifested capability contract derived from the canonical schema/config-menu rather than copying web settings, and identifies M0 (docs/manifest only) and M3 (automation gate) as the cheap first wins. egui has no settings/config editor today; the only persisted state is the browser-local handoff context (`EGUI_CONTEXT_KEY`). i18n/theming, VN rendering and any admin surface remain epic non-goals.

**Acceptance Criteria:** See the checklist below.

## Acceptance Criteria

- [ ] M0: one matrix classifies canonical keys for `web`/`tui`/`harness`/`egui` using `supported`/`read_only`/`local_only`/`not_applicable`/`deferred` with reason/owner; `loop-lore.egui-context.v1` is listed as local-only, not server config.
- [ ] M0 states "experimental, opt-in, non-default" and names no default-frontend switch; no runtime behavior changes.
- [ ] M3: the drift gate from `TASK-config-surface-manifest-and-drift-gate.md` covers the egui column and fails on an unclassified new key or an undeclared localStorage key; no new egui-only config format.
- [ ] M2 (single-slice settings parity) is recorded as conditional: it starts only on explicit product pull, uses an existing backend schema+API, and keeps web as the source of truth.
- [ ] An explicit non-goals table records: no egui code in this batch, no admin/VN/i18n/theme parity, no WebSocket/transport rewrite, no desktop productization.

## Evidence

- `.tmp/research/egui-next-web-frontend-config-parity-plan-2026-12-05.md:48-61` (M0–M4 milestones and exit criteria), `:62-69` (non-goals), `:105-113` (parity contract), `:123-146` (minimal check shape and local-only keys), `:160-166` (bottom line).
- `.plan/epics/epic-experimental-egui-frontend.md:218-220` (deliberately out of roadmap: i18n/theming, VN, admin), `:100-104` (shipped parity rows, open view-model layer).

## Related

- `TASK-config-surface-manifest-and-drift-gate.md` (umbrella manifest/gate this follow-up consumes), `epic-experimental-egui-frontend.md`.

## Non-goals

- No Rust/wasm edits, no bridge or host-page changes, no new egui settings UI, no tests requiring an egui build.
- No pull of M1/M2/M4 implementation into this batch.