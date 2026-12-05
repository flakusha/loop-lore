<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: egui TUI world map inventory read views

**Status:** Postponed
**Priority:** low
**Effort:** Medium

**Summary:**

Add native egui/TUI read-only views for the current location, world map zones and owned inventory, reusing existing TUI widgets and existing JSON read APIs. No new backend endpoints and no web-parity work.

**Context:**

`native/loop-lore-egui/src/app.rs:120-149` holds only commands, role, gallery, templates and the new-chat form; a scoped search for `inventory|world_map|map_zone|choice|location` over the crate found only `storage.rs:56-58` (a browser redirect). TUI command descriptors are group/moderation only (`src/tui/chat/group-commands.ts:18-21`, `src/tui/chat/moderation-commands.ts:15-17`), and the egui epic parity rows 1-6 (`epic-experimental-egui-frontend.md:209-219`) contain no world/inventory row. Existing avatar tickets cover avatars only; the web inventory panel is a separate ticket. Native adoption is an operator decision, so this ticket is Postponed until that decision affirms egui/TUI as a supported surface.

**Acceptance Criteria:**

- [ ] The operator's native-adoption decision is recorded as the unblock condition before implementation starts; until then the ticket stays Postponed.
- [ ] One TUI read command shows the current location, adjacent/zone list and owned inventory items from existing GET routes, with keyboard navigation and no write actions.
- [ ] One egui panel toggles from the existing top bar and renders the same read-only views from existing JSON endpoints; no new server route is added.
- [ ] Existing avatar/parity tests, TUI API-contract tests and egui lint still pass; `frontend.mode` stays `htmx` by default.

**Epic:** .plan/epics/epic-experimental-egui-frontend.md
**Related:** .plan/tickets/TASK-EGUI-EMOTION-AVATAR-DISPLAY.md, .plan/tickets/TASK-TUI-EMOTION-AVATAR-DISPLAY.md, .plan/tickets/TASK-in-chat-inventory-panel-reusing-inventoryfactory.md, .plan/tickets/TASK-tui-vn-choice-question-prompts-inline.md
**Caveats:** Unblock condition is an operator native-adoption decision; no new backend endpoints, no web parity, no default-frontend switch, read-only only; TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability.
**Evidence:** native/loop-lore-egui/src/app.rs:120-149; native/loop-lore-egui/src/storage.rs:56-58; src/tui/chat/group-commands.ts:18-21; src/tui/chat/moderation-commands.ts:15-17; .plan/epics/epic-experimental-egui-frontend.md:209-219; .tmp/research/inchat-canvas-extra-gaps-frontend-2026-12-05.md §9; .tmp/research/egui-next-web-frontend-config-parity-plan-2026-12-05.md §1.3, §2.
