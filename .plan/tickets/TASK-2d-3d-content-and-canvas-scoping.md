<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# TASK: 2D/3D content + canvas — 1.0.0 scoping

**Status:** Not Started
**Priority:** medium
**Effort:** Small
**Type:** Task
**Tags:** 2d, 3d, canvas, asset-type, 1-0-0, scoping
**Epic:** epic-3d-generation.md
**Caveats:** Security: 3D assets are user-owned uploads and must keep the same ownership/encryption parity as image assets. Authorization: 3D asset serving must reuse the existing permission-scoped asset routes, never a new unauthenticated path. Parallelism: 3D asset ingestion shares the asset service with images — no second upload pipeline. Partial failure: a failed 3D rendition (thumbnail/poster) degrades to the poster, never to a broken asset row. Rollback: the `model3d` asset type is additive; removing it is a migration, so the slice must land behind a format-detected type, not a flag day. Stale state: renditions are cached; a rendition regeneration must invalidate the cached poster. Observability: rendition failures surface in the existing asset-service logs.
git issue: 1c6e074

**Summary:**

Scoping ticket for the "2d/3d canvas integration" and "2d, 3d automated contextually and historically bound content development" desirable items, now folded into the 1.0.0 release scope. The 2D canvas is already shipped; 3D does not exist yet (no asset type, no renderer). This ticket draws the 1.0.0 boundary across the existing 3D epic family — it implements nothing.

**Context:**

Current state on dev (verified read-only at the worktree base):

- The 2D canvas is shipped and live: `src/frontend/alpine/game-canvas/` (Alpine component + draw/click/zones/writeback helpers, `index.ts:1-33` documents the component), rendered from `src/components/chat/game-canvas.html`.
- There is **no 3D asset type**: `src/db/enums-content.ts:27-34` defines `AssetType` as image/audio/video/model/memory/other — `model` is the generic honkbox/Blender GLB bucket (`src/generation/blender-glb-persistence.ts:75`), not a 3D display type.
- There is **no 3D renderer dependency**: `package.json` has no three/babylon/playcanvas/webgl entry (grep for `three|babylon|playcanvas|gltf|model3d|webgl` returns no matches), so no in-app 3D view can exist yet.
- The 3D epic is `Not Started` and phases its work: `.plan/epics/epic-3d-generation.md:8` (status), `:35-38` (goal 1 — `AssetType` gains `model3d`), `:147-149` (phase A rows: asset type + serving, licence fence, viewer lazy mount), `:150-159` (phases B–D).
- The 2D world epic is `Not Started`: `.plan/epics/epic-2d-sprite-world.md:8`.
- The umbrella chat-3D ticket is `Not Started` and has no owning epic: `TASK-3d-view-modes.md` (`**Epic:** (none — proposed epic never materialized)`).

"Done" for 1.0.0 means:

1. **2D canvas (in scope, mostly shipped):** the chat's world game canvas stays the 1.0.0 exploration surface — zone click-to-move, entity rendering, write-back — and its shipped behavior is documented in the 1.0.0 release notes. No new 2D rendering feature is added.
2. **3D content pipeline (out of scope for 1.0.0):** reconstruction/generation pipelines (TRELLIS.2, Pixal3D, Hunyuan3D, photogrammetry) stay deferred. 1.0.0 does not generate 3D content.
3. **3D display (in scope, minimal):** a 3D asset that a user uploads or that arrives from the Blender/honkbox path is displayable as a progressive enhancement — device-tier gated, poster-first, `<model-viewer>`-style lazy mount — with the 2D poster as the fallback. That is exactly phase A of the 3D epic (`epic-3d-generation.md:147-149`) plus the tier gate (`TASK-device-tier-detector-for-3d-progressive-enhancement-gate.md`, Not Started).
4. **Context/historical binding (out of scope for 1.0.0):** automatically generating 2D/3D content bound to context and history is deferred; 1.0.0 only displays what already exists.

Explicit non-goals:

- 3D generation/reconstruction, mesh repair/decimate/UV/PBR bake, rig attach, the render-judge loop, and open-in-editor handoff (epic phases B–D, `epic-3d-generation.md:150-159`).
- A bespoke 3D engine, a full 3D scene graph, or 3D replacing the 2D canvas.
- Sprite/parallax 2D world simulation (`epic-2d-sprite-world.md` stays Not Started; the shipped 2D canvas is the 1.0.0 slice).
- Any 3D asset type naming other than the epic's `model3d` single format-discriminated type.

Non-duplication rationale — existing tickets checked and why they do not cover this:

- `TASK-3d-asset-type-and-serving.md`, `TASK-3d-frontend-viewer-lazy-mount.md`, `TASK-fence-3d-workflow-node-licenses.md` (all Not Started): the phase-A implementation legs. They build one piece; none states which parts of the 3D epic are 1.0.0 versus deferred.
- `TASK-3d-gltf-assets.md` (Not Started), `TASK-3d-view-modes.md` (Not Started, no epic), `TASK-gallery-set-and-3d-surface.md` (Not Started), `TASK-3d-asset-type-and-serving.md`: per-feature builds, no release-boundary statement.
- `TASK-reconcile-world-display-plan-drift-from-2d-canvas-3d-world-r.md` (Not Started): a plan-drift reconciliation for the 2D-canvas vs 3D-world display story; it is a documentation fix, not the 1.0.0 scope decision.
- `TASK-device-tier-detector-for-3d-progressive-enhancement-gate.md` (Not Started): the gating mechanism the 3D display slice depends on.
- `epic-3d-generation.md` (Not Started) and `epic-2d-sprite-world.md` (Not Started): the owning epics. They are linked as owners; they do not state the 1.0.0 cut.

**Acceptance Criteria:**

- [ ] The 1.0.0 boundary above is recorded against the 3D epic: phase A (asset type + serving, tier-gated lazy-mount viewer, poster fallback) in scope; phases B–D explicitly deferred to post-1.0.0, with the phase rows in `epic-3d-generation.md:147-159` annotated in place.
- [ ] The in-scope phase-A tickets (`TASK-3d-asset-type-and-serving.md`, `TASK-3d-frontend-viewer-lazy-mount.md`, `TASK-device-tier-detector-for-3d-progressive-enhancement-gate.md`) are linked from this ticket as its implementation children.
- [ ] `TASK-3d-view-modes.md` gets an owning epic link (it currently states none) or is explicitly marked as superseded by the 3D epic rows.
- [ ] The shipped 2D canvas behavior (`src/frontend/alpine/game-canvas/`, `src/components/chat/game-canvas.html`) is named in the 1.0.0 release notes as the 1.0.0 world-exploration surface, with no new 2D feature promised.
- [ ] The release notes state that 1.0.0 ships no 3D content generation and no 3D scene graph.

## Scoping (2026-12-13)

Boundaries between the shipped 2D canvas and the sprite-world epic:

- **Shipped 2D canvas = the 1.0.0 world surface.** The in-chat canvas
  (`src/frontend/alpine/game-canvas/`, `src/components/chat/game-canvas.html`)
  renders the extracted game state — a `grid` (width/height) with entities and
  items placed at integer `x`/`y` cells (`src/validation/schemas.ts`,
  `docs/spec/game-canvas.md`) — plus zone layers and click-to-move write-back.
  1.0.0 ships this behavior as-is; no new 2D rendering feature is promised.
- **The sprite-world epic extends that surface, it does not replace it.**
  `epic-2d-sprite-world.md` adds the spatial data model on top of the grid
  keys (`world_maps`, `map_zones`, `spawn_points`, `actor_snapshots` —
  continuous `x`/`y` plus zone membership), the simulation tiers, the
  procgen flow, and a shared battle-entrance rule table evaluated from both
  the chat-initiated and the sprite-proximity path.
- **Out of scope for 1.0.0.** The sprite-world epic stays `Not Started`: no
  sprite pipeline, no NPC simulation tiers, no movement/prediction loop, no
  parallax/floors, no procgen. The epic's own sub-epic sequencing starts with
  the spatial layer and view-only map, and 1.0.0 does not start it.
- **Relationship to 3D.** 3D display (phase A of `epic-3d-generation.md`) is
  tier-gated and poster-first; the 2D canvas stays the fallback surface.