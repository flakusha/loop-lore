<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: ComfyUI first-class: standalone auto-start config + lifecycle

**Status:** Done
**Priority:** high
**Effort:** Medium (config schema + spawner + admin status endpoint)
**Summary:** `ComfyUIAutoStartConfig` + `start-comfy.ts` spawner probing `/system_stats` for readiness + admin status surface; defines the standalone-vs-proxy baseUrl contract consumed by the rest of the first-class program.
**Context:** First-Class Program step 1 (`epic-comfyui-plugin.md` § First-Class Program, 2026-09-25). Standalone mode is new; llama-swap `comfyui_auto` passthrough already landed. Auto-start must be opt-in via config and report health through the admin surface.

**Acceptance Criteria:**
- [x] `ComfyUIAutoStartConfig` in config schema: enabled, baseUrl, binary/launch args, readiness timeout.
- [x] `start-comfy.ts` spawner launches the process, polls `GET /system_stats` until ready, and surfaces failures as admin-visible status (not silent catch).
- [x] Admin status endpoint reports standalone state (starting/ready/failed/stopped) + baseUrl.
- [x] Standalone-vs-proxy baseUrl contract documented: which component owns URL resolution in each mode.
- [x] Unit tests cover config parsing, readiness polling, and failure surfacing.
- [ ] `bun run check` green.

**Epic:** epic-comfyui-plugin
**Tags:** comfyui, standalone, auto-start, lifecycle, spawner
**Related:** epic-comfyui-plugin.md § First-Class Program, TASK-comfyui-first-class-client-id-websocket-progress-in-comfyuic


git issue: 5bd5c7e

## Status Notes

- Landed in `tree/nc-comfyui-autostart` (branch `nc-comfyui-autostart`, base dev; NOT finalized/pushed/tagged). Config: `ComfyUIAutoStartConfig` (`packages/core/src/config/schema/auto-start.ts`) + `autoStart.comfyui` key; example blocks in `configs/config.example.{toml,yaml}` (commented = default OFF); generated `schemas/{config.generation,loop-lore-config,loop-lore-config.toml,env}.schema.json` via `bun run config:generate-schema` + `config:generate-toml-schema` + `config:generate-env-schema` (domain schemas no-op). Load-time validation added in `packages/core/src/config/schema-class/validate.ts` (non-array args / port-less baseUrl rejected at load).
- Lifecycle: `src/services/server-external-manager/start-comfy.ts` — spawn, poll `GET {baseUrl}/system_stats`, explicit `starting/ready/failed/stopped` status with reason (`getComfyUIAutoStartStatus`), already-running skip, idempotent `stopComfyUIAutoStart`; manager delegates via `startComfyUI`; boot wiring in `src/server/init-background-services.ts` next to the llama/sd.cpp auto-starts. Supervision note: the supervisor restarts llama/sd instances; a comfyui instance is tracked (`ServerInstance type "comfyui"`, `launch.kind "comfyui"`) but restart-on-death is NOT wired (out of ticket scope) [INFERENCE: supervise.ts maps only the llama/sd kinds].
- Status surface: the existing `GET /api/admin/sd-status/comfyui` discovery sweep lists the enabled auto-start instance as `source:"auto-start"`, name `auto-start`, `dispatching:false`, plus `autoStartState`/`autoStartReason` fields (`src/validation/schemas/admin.ts` extended; no new endpoint).
- Standalone-vs-proxy contract: standalone mode — loop-lore spawns `binary args…` and the OPERATOR owns the launch args, which must bind the port encoded in `baseUrl`; loop-lore resolves the URL from `generation.autoStart.comfyui.baseUrl` (default `http://127.0.0.1:8188`) for readiness + status, never from a separate port knob. Proxy mode (`llama-swap` `comfyui_auto`) — llama-swap owns URL resolution and loop-lore consumes the proxy baseUrl from the provider/store config; the auto-start key is ignored.
- Ticket premise vs dev: the proxy passthrough (`comfyui_auto`) was already landed (per ticket Context); everything in the ACs was still missing — the whole scope above is new. `bun run check` remains unticked: the lane ran targeted verification only (scoped tests, eslint/dprint, typecheck:backend, schema gates), per the standing no-full-check rule. **Status note (2026-12-31 reconcile):** shipped on dev (original `nc-comfyui-autostart` code, last touched as `d96c29fb0` `fix(services): drain auto-started server output into the logger`) and wired into image dispatch by `747bd8837` (`feat(generation): dispatch auto-started image providers`); status flipped to Done with a skipped-gate caveat — force-finalize skipped Step 2/3 gates, so the full `bun run check` AC remains unverified.
- Tests: `src/services/server-external-manager/start-comfy.test.ts` (new), `src/routes/admin/comfyui-status.test.ts`, `src/server/init-background-services.test.ts`, `packages/core/src/config/load.test.ts` — all fake spawner/prober, no real ComfyUI process.

**Related:**
- Review fixes (2026-11-29, second commit): child stdout/stderr are inherited instead of piped (an unread pipe would freeze ComfyUI once its ~64KB kernel buffer fills); an external ComfyUI that already answers `GET {baseUrl}/system_stats` is adopted (status `ready`, reason `already running at <url> (not spawned by loop-lore)`, no instance pushed — loop-lore does not own that process); unplanned child death now flips the status to `failed` with `process exited with code <code>` while an intentional stop still reads `stopped`; the test stub lives under the shared `appTmpRoot("test")` and is removed in `afterAll`.
- R4 finding: the generated schemas intentionally carry only `llamaCpp` and `sdCpp` under `generation.autoStart` — `src/config/sections/generation/meta.ts` composes exactly those two metas, so `llamaSwap`, `honkbox` AND the new `comfyui` keys are absent from `schemas/*.json` by construction (pre-existing generator gap, not a regression of this lane). The committed schema diffs are the byte-exact current generator output (regeneration reproduces them empty-diff; the matting `backend` description drift is real freshness from dev). Follow-up candidate: extend the meta composition so all autoStart entries are covered.
