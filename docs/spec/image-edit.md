<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# Image Edit Index

Status: shipped index (2026-12-16), not aspirational design. Image *editing*
(existing image through a workflow template) is a different surface from image
*generation* (text-to-image); the generation dispatch lives in
`src/generation/image-engine/index.ts` and is out of scope here.

## Layout (read this first)

The implementation lives in the assets package; the `src/image-edit/` modules
are re-export shims. For example `src/image-edit/routes.ts:4` re-exports
`@loop-lore/assets/image-edit/routes`. Pointers below name the real files.

## What exists

| Surface | Entry point | Notes |
| --- | --- | --- |
| HTTP route table | `imageEditRoutes` in `packages/assets/src/image-edit/routes.ts:467`; `GET /api/v1/image-edit/templates` (`:492`), `GET /nodes` (`:501`), `GET /capabilities` (`:504`), `GET /health` (`:507`), `POST /run` (`:510`) | Mounted on the versioned content surface (`src/routes/v1/content-surface.ts:14`). |
| Run handler | `packages/assets/src/image-edit/routes.ts:170` (`handleRun`) — resolves `template_id` against the template registry (`:212`), validates declared ranges/discovered sampling enums (`:145`, `:301`) | One validation pass over declared ranges and discovered sampling enums. |
| Discovery handlers | `handleTemplates` (`packages/assets/src/image-edit/routes.ts:343`), `handleNodes` (`:371`), `handleCapabilities` (`:395`), `handleHealth` (`:433`) | `status` on nodes distinguishes an unreachable server from an empty node list. |
| Providers | `ComfyUIEditProvider` (`packages/assets/src/image-edit/routes.ts:80`), `SDServerEditProvider` (`:81`, implementation under `packages/assets/src/image-edit/providers/sd-server-provider/`), honkbox (`honkboxProvider`, `:88`) | An unconfigured/unreachable honkbox yields an unhealthy provider instead of throwing, so capabilities/health routes stay 200. |
| Generated-image registration | `registerGeneratedImageAsset` (assets package, image-edit folder) | Shared by the ComfyUI, sd-server and honkbox providers: calls `persistGeneratedImages` with dedupe disabled so each run stays a distinct asset (`perceptualHash` optional), returning `/api/v1/assets/{id}/raw`. |
| Builtin templates | `packages/assets/src/image-edit/templates/builtin/` (`txt2img.ts`, `img2img.ts`, `inpaint.ts`, `controlnet.ts`, `upscale.ts`, `lora.ts`) | Template availability/discovery is its own surface: `template-availability.ts`, `template-list.ts`, `template-registry.ts` in the same package. |
| Run guards | `packages/assets/src/image-edit/run-authz.ts`, `validate-run-params.ts`, `provider-selection.ts`, `credentials.ts`, `node-availability.ts` (mirrored as shims under `src/image-edit/`) | Authorization, parameter validation, provider pick, BYO credentials. |

## Open / gaps

- Backend availability is configuration-bound: with no ComfyUI, sd-server, or
  honkbox endpoint configured, the discovery routes still answer while `run`
  has no live upstream. Use `GET /health` / `GET /capabilities` as the
  discovery surface rather than assuming a backend.
- Prior coverage was research-only (`docs/meta/research/image-editing-models.md`);
  this index supersedes the need to mine it for entry points, but the research
  itself is kept, not duplicated here.

## Related docs

- [`docs/meta/research/image-editing-models.md`](../meta/research/image-editing-models.md) — model research behind the provider choices
- [`docs/spec/integrations/image-generation.md`](integrations/image-generation.md) — generation-side integration spec (sibling surface, not this one)
- [`docs/spec/integrations-architecture.md`](integrations-architecture.md) — honkbox provider boundary
