<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Wire game-canvas clicks to travel and VN-select endpoints

**Status:** Not Started
**Priority:** medium
**Effort:** Medium
**Caveats:** TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability

**Summary:**

game-canvas click (`src/frontend/alpine/game-canvas/index.ts:133-160`) hit-tests tokens then only sets `selected` and redraws; no travel, zone-at or VN-select call exists. The validated edge-hop POST is `src/routes/worlds/location-edges.ts:331-378` (`src/locations/edge-travel.ts:184-250`); VN select is `src/routes/chats/vn-choices.ts:193-230`. Zone ids must come from the existing `zone-at` route (`src/routes/worlds/map-zone-routes.ts:186`; `src/worlds/maps.ts:151-187`), never from client coordinates. 2026-12-05 re-verification: `.tmp/research/inchat-canvas-chat-vn-inventory-2026-12-05.md` §4 G1 and §5.1. Acceptance unchanged: invalid clicks toast, never silently no-op; server stays authoritative.

**Context:**

The canvas is shipped and read-only (15 s visibility-gated poll, click = selection); the travel and VN-select endpoints are shipped but disconnected from it. This ticket wires the click, not a new canvas or backend. Zone overlay rendering is tracked separately in `.plan/tickets/TASK-bind-chat-canvas-to-world-map-zones.md`; the shared click payload contract remains `TASK-2d-world-review-canvas-click-to-vn-choice-card-payload-contr`.

**Acceptance Criteria:**

- [ ] A click on a zone rect resolves `zone-at` and POSTs the anchored location to the validated travel endpoint; a server-rejected hop shows a toast.
- [ ] A click on an actor/choice emits the shared payload contract and POSTs VN select; invalid clicks show a toast.
- [ ] Targeted canvas tests and typecheck:frontend pass; no canvas context loss after htmx swaps.
