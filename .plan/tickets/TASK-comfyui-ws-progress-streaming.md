<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# TASK: ComfyUI /ws Progress Streaming to Frontend

**Status:** In Progress
**Priority:** High
**Effort:** Medium
**Type:** Task
**Tags:** comfyui, websocket, progress, streaming, frontend
**Epic:** epic-comfyui-plugin
**Summary:** See ## Summary below.
**Context:** See ## Context below.
**Acceptance Criteria:** See ## Acceptance Criteria below.

## Summary

Stream ComfyUI execution progress over `/ws` to the frontend, replacing
poll-only status with live progress events. Prereq: `client_id` on submit
(epic Phase 0) so executions scope to one WS client.

## Context

`epic-comfyui-plugin.md` status table (verified at HEAD): HTTP client
`src/generation/providers/comfyui.ts` implements `submitWorkflow`
(`POST /prompt`, body `{ prompt }` only — no `client_id`), `pollResult`
(`GET /history/{id}`), `waitForCompletion(promptId, timeoutMs?)` + `runWorkflow`
(submit → poll → download); `/ws` row is ❌. Progress callbacks (`onProgress`)
exist at the edit-provider layer (`ImageEditExecuteOpts.onProgress`, fanned out by
`ComfyUIEditProvider.execute` + sd-server providers) — not in `ComfyUIClient`, which has no WS channel. Image-edit side consumes via
`ComfyUIEditProvider` (`src/image-edit/providers/comfyui-provider.ts`)
behind `POST /api/v1/image-edit/run` (`src/image-edit/routes.ts:69` `handleRun`); generation side via `generateComfyUI`
(`src/generation/image-engine/comfyui.ts`) + `handleImageGeneration`
(`src/generation/image-gen-route.ts`). Both callers poll today.

## Acceptance Criteria

- [x] `ComfyUIClient.submitWorkflow` accepts optional `client_id` and sends it in the `/prompt` body; executions scope per client (landed `6334173d4`: `comfyui.ts:163`).
- [x] New `subscribeProgress(promptId, clientId, onEvent)` opens `/ws?clientId=...`, routes events into `ImageEditProgress`, closes on terminal state; poll remains fallback (landed `6334173d4`: `comfyui-progress.ts`, wired in `waitForFiles`).
- [x] `ComfyUIEditProvider.execute` and `generateComfyUI` surface progress to callers without changing result shapes (landed `6334173d4`: `onProgress` fan-out, `waitForFiles` progress hook).
- [ ] `POST /api/v1/image-edit/run` exposes progress to the frontend (SSE or WS fan-out); gallery/template UI shows live progress instead of spinner
- [x] Tests cover `client_id` body + WS event routing (mock socket); fallback-to-poll covered when WS fails (landed `6334173d4`: `comfyui-progress.test.ts`, 45 pass).

## Related

- `epic-comfyui-plugin.md` (Phase 0 `client_id` prereq, Phase 4 WS item)
- `src/generation/providers/comfyui.ts` (client), `src/image-edit/providers/comfyui-provider.ts` (edit consumer)
- `TASK-assistant-creative-studio-workflow-gallery-edit.md` (gallery UX consumer of progress)

## Notes

- Status note (migrated from the **Status:** line): backend landed `6334173d4`; frontend fan-out open
