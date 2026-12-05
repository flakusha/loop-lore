<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: Expose canvas and VN config knobs

**Status:** Not Started
**Priority:** low
**Effort:** Medium

**Summary:**

Expose the in-chat canvas and VN display constants as default-preserving operator knobs on the existing config surface. Cover the canvas poll interval, render-cell cap and cell clamp, VN choice/transition timing, stage sprite cap, and mood/canvas display settings. No new config schema layer, file format or third surface.

**Context:**

Today the values are literals: `src/frontend/alpine/game-canvas/index.ts:17-20` (15 000 ms poll, 16/48 px cell clamp, 64-cell cap), `src/frontend/alpine/game-canvas/draw.ts:48,50-55` (placeholder text and token palette), `src/frontend/vn/transition-engine.ts:20-26` (fade 400 / cut 0 / dissolve 600 / slide 300 / wipe 400 ms) and `src/frontend/vn/sprite-stage.ts:57-67` (five slot layouts, `MAX_STAGE_SPRITES = 5`). The canonical server config is `packages/core/src/config/sections/web.ts:13-16,42-70` (`WEB_DEFAULTS`, `WebSection`, `webMeta`), surfaced through the config menu and `sectionMetas`; the scoped config search found no canvas/VN keys (`packages/core/src/config/sections/web.ts:13-16,42-70` only `editor`/`terminal`). Per-chat `gm_config` fields are a separate existing ticket and must stay authoritative over global defaults. The config-parity research requires the canonical schema to remain the single definition, with no egui-only config fork.

**Acceptance Criteria:**

- [ ] `web` config defaults/meta gain `canvas`/`vn` subobjects for poll interval, render cap, cell clamp, transition durations, stage cap and display knobs, using the existing `WebSection`/`sectionMetas` config-menu path only.
- [ ] With no override, every rendered value equals today's constant: 15 000 ms poll, 64-cell cap, 16/48 px clamp, the four listed transition durations, five sprite slots and the current palette/labels.
- [ ] Canvas init and VN settings resolution read the resolved values; invalid or absent values fall back to the defaults instead of throwing.
- [ ] Per-chat VN `gm_config` settings still win over the new global defaults; no second config file, schema layer or egui-only surface is introduced.
- [ ] Targeted config/canvas/VN tests and `typecheck:frontend` pass with default config producing no UI change.

**Epic:** .plan/epics/epic-config-extensions.md
**Related:** .plan/tickets/FEAT-expose-full-vn-settings-from-spec.md, .plan/tickets/TASK-admin-system-config-generation-tunables-context-window-guard.md, .plan/tickets/TASK-bind-chat-canvas-to-world-map-zones.md
**Caveats:** Per-chat precedence must be preserved; invalid values must fall back, never fail rendering; no third config surface (config-parity research §3.3); TOCTOU, security, authorization, parallelism, lock/unlock lifecycle, partial failure, rollback, stale state, data races, idempotency, observability.
**Evidence:** src/frontend/alpine/game-canvas/index.ts:17-20; src/frontend/alpine/game-canvas/draw.ts:48,50-55; src/frontend/vn/transition-engine.ts:20-26; src/frontend/vn/sprite-stage.ts:57-67; packages/core/src/config/sections/web.ts:13-16,42-70; .tmp/research/inchat-canvas-extra-gaps-frontend-2026-12-05.md §6; .tmp/research/egui-next-web-frontend-config-parity-plan-2026-12-05.md §3, §3.3.
