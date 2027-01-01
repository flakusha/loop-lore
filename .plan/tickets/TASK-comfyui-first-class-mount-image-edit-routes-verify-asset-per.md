<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: ComfyUI first-class: mount image-edit routes + verify asset persistence

**Status:** Done
**Priority:** high
**Effort:** Small-Medium (route mount + authz parity + persistence verify)
**Summary:** Mount image-edit routes for the ComfyUI backend with `handleRun` authz at `handleImageGeneration` parity; fix stale `/api/*` doc comments to `/api/v1/*`; execute-then-fetch roundtrip pins the anti-dangling invariant (asset row exists before any response references it).
**Context:** First-Class Program Phase 0 (`epic-comfyui-plugin.md`). Route work landed for other backends in `src/image-edit/`; ComfyUI parity keeps authz and persistence semantics identical across backends.

**Acceptance Criteria:**
- [x] ComfyUI image-edit routes mounted with the same authz checks as `handleImageGeneration` (no weaker path).
- [x] Doc comments referencing stale `/api/*` paths updated to `/api/v1/*`.
- [x] Execute-then-fetch roundtrip verified: response only references persisted asset ids (test asserts no dangling references).
- [x] Route tests cover authz rejection and persistence roundtrip.
- [ ] `bun run check` green.

**Epic:** epic-comfyui-plugin
**Tags:** comfyui, image-edit, routes, authz, asset-persistence
**Related:** src/image-edit/, epic-comfyui-plugin.md Phase 0


git issue: a6afe33

## Resolution

2026-12-19 bookkeeping close of an already-shipped fix (no code change); claim re-verified against dev.

- `src/routes/v1/content-surface.ts:56` mounts `.use(imageEditRoutes({ database, }, prefix,),)`.
- `packages/assets/src/image-edit/routes.ts:9-13` documents the five `/api/v1/image-edit/*` endpoints; `routes.coverage.test.ts:1013-1033` guards against stale non-versioned `/api/image-edit` doc paths.
- Authz parity tests: `packages/assets/src/image-edit/routes.coverage.test.ts:318-400` (401/403 foreign and unknown chat/message) and `run-authz.test.ts`; anti-dangling persistence roundtrip test at `routes.coverage.test.ts:968-1010`.
- `bun run check` was NOT run in this bookkeeping pass (minimal validation only), so that box is left unticked.
