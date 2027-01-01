<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# EPIC: Monorepo Package Separation

**Overview:** Incremental extraction of domain packages under `packages/` with boundary ratchets — monorepo stays (`.tmp/research/MonorepoWorkspaceCutting.md:71-75`); no repo split, no runtime/DB change, no Nx/Turborepo (`packages-monorepo-next-cut-2026-11-24.md:55`).

**Status:** In Progress
**Status Note:** Slice 1 core ring (dev `ad9ff4190`), Slice 3 i18n, Slice 4 partial — assets (`4e545f736`) + plugins (`bc31fe332`) landed. Slices 0 ledger, 2 gates remainder, 4 domains (chat/rpg/assistant/server/frontend/tui/cli), 5 cleanup not started (PSH:14, D9 at PSH:93). Package-split plan S0 (Dockerfile ships `packages/` workspaces) DONE `1a4805463`; S1 (boundary-ratchet freeze, all four maxima frozen) DONE `3199dfe4f`.
**Priority:** Medium
**Effort:** Large
**Type:** Feature Epic
**Tags:** monorepo, packages, boundaries, ratchet
**Parent Epic:** Shared Client SDK (epic-shared-client-sdk.md)

## Summary

Track the remaining package-separation slices. Already decided, do not relitigate: repo split / Deno / DB change rejected; bundler pruning / conditional exports rejected (D8); deps stay at root (D7); test colocation kept (D2); assets+plugins cut before chat/rpg — keep; SDK package held pending a named integrator (XG-32).

## Tasks

- [ ] Slice 2 gates remainder — size/wiring/knip/ESLint coverage of `packages/` (TASK-slice-2-gates-remainder-package-coverage-for-size-wiring-kni.md)
- [x] Plugins boundary ratchet test (TASK-plugins-boundary-ratchet-test-for-packages-plugins.md) — Done via commit a1cbe241e on `packages-wave-1226i` (pending finalize)
- [ ] Assets ratchet 195 ratify-or-decouple decision (TASK-assets-ratchet-195-ratify-or-schedule-decoupling.md) — ratified as freeze-at-196 by S1 (`3199dfe4f`, maxima frozen 2026-12-27); decoupling deferred to package-split plan S6, unticked pending a standalone decoupling ticket
- [ ] Next extraction candidate research: chat, rpg, assistant (TASK-next-package-extraction-candidate-research-chat-rpg-assistan.md)
- [ ] `src/db` into core — deferred decision record (TASK-move-src-db-into-core-deferred-decision-record.md)

## Dependencies

- **Parent hub:** Shared Client SDK (`epic-shared-client-sdk.md`) — the monorepo workspace task there is satisfied by this epic progressively.
- Dev green (P0 lanes) precedes any new extraction implementation.
