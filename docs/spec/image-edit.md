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
| HTTP route table | `imageEditRoutes` in `packages/assets/src/image-edit/routes.ts:423`; `GET /api/v1/image-edit/templates` (`:448`), `GET /nodes` (`:455`), `GET /capabilities` (`:456`), `GET /health` (`:457`), `POST /run` (`:458`) | Mounted on the versioned content surface (`src/routes/v1/content-surface.ts:14`). |
| Run handler | `packages/assets/src/image-edit/routes.ts:152` (`handleRun`) — resolves `template_id` against the template registry (`:194`), validates declared ranges/discovered sampling enums (`:127`) | One validation pass over declared ranges and discovered sampling enums. |
| Discovery handlers | `handleTemplates` (`packages/assets/src/image-edit/routes.ts:311`), `handleNodes` (`:337`), `handleCapabilities` (`:361`), `handleHealth` (`:399`) | `status` on nodes distinguishes an unreachable server from an empty node list (`:334`). |
| Providers | `ComfyUIEditProvider` (`packages/assets/src/image-edit/routes.ts:76`), `SDServerEditProvider` (`:77`, implementation under `packages/assets/src/image-edit/providers/sd-server-provider/`), honkbox (`honkboxProvider`, `:84`) | An unconfigured/unreachable honkbox yields an unhealthy provider instead of throwing, so capabilities/health routes stay 200 (`:79-82`). |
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
