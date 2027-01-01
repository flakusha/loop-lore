<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# BUG: ComfyUI model-folder comments and mocks must match stock server shape

**Status:** Done
**Priority:** Medium
**Effort:** Small
**Epic:** epic-comfyui-first-class-citizen
**Caveats:** partial failure, stale state, observability

**Context:**

Discovery docs and mocks encode folder aliases absent from stock ComfyUI; correct the documented shape.

**Summary:**

Discovery comments and tests encode folder aliases that do not exist on stock ComfyUI. The discovery filter happens to avoid the resulting failure, but the documented shape is wrong.

**Evidence:**

- `https://docs.comfy.org/development/comfyui-server/comms_routes`
- ComfyUI v0.46.0 release notes.
- Research-cited discovery aliases, comments, and mocks in `.tmp/research/tomorrow-followups-2026-11-21.md`.

**Scope:**

- Correct `clip`/`unet` wording to the live registry keys.
- Document that GGUF-specific aliases require ComfyUI-GGUF.
- Correct the test mock so it uses the stock `/models` shape.
- Do not change discovery filtering unless a live-server test exposes a separate defect.

## Resolution

Already fixed on dev by `6b0c59dd7` (`feat(comfyui): fix converter modes and wire discovery substrate`) and discovery follow-ups. Verified 2027-01-01 against dev `4d1fae759`:

- `src/generation/providers/comfyui-model-discovery.ts:31,101-102,205` — comments name stock folder keys; GGUF loaders documented as requiring ComfyUI-GGUF.
- `src/generation/providers/comfyui-model-discovery.test.ts:58,108` — stock `/models` / object-info shape mocks.
- All acceptance boxes were already ticked in the body.
- Targeted: `comfyui-model-discovery.test.ts` green (181 pass across 9 files).

No code change required.

**Acceptance Criteria:**


git issue: 13d3d27

- [x] Comments name the live stock folder keys.
- [x] GGUF requirements are explicit.
- [x] Mocks use a realistic stock `/models` response.
- [x] Discovery/model tests pass.
