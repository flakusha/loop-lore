<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# Image Generation: sd-server Integration

Backend: `stable-diffusion.cpp` (`sd-server`). Local image generation server using `stable-diffusion.cpp` with three API families.

## Building sd-server

## Starting

```bash
sd-server --model /path/to/model.gguf --port 9000
```

Key flags: `--threads`, `--wtype`, `--rng`, `--diffusion-fp16`, `--vae-fp16`, `--control-net-path`, `--lora-model-dir`, `--embd-dir`, `--taesd-path`, `--esrgan-path`, `--output-dir`, `--cfg-scale`, `--sample-method`, `--steps`, `--seed`, `--batch-count`, `--clip-skip`.

## API Families

### 1. OpenAI API (`/v1/...`)

**`POST /v1/images/generations`** — standard OpenAI fields: `prompt`, `n`, `size` (`WIDTHxHEIGHT`), `output_format` (png/jpeg/webp). Response: `{ data: [{ b64_json }] }`.

**`POST /v1/images/edits`** — image-to-image via multipart: `prompt`, `image[]`/`image`, `mask`, `n`, `size`, `output_format`.

**Native extension**: embed sdcpp params in prompt: `"a landscape <sd_cpp_extra_args>{\"sample_params\":{\"sample_steps\":28}}</sd_cpp_extra_args>"` — extracted and stripped before generation.

### 2. WebUI API (`/sdapi/v1/...`)

**`POST /sdapi/v1/txt2img`** — full param control:

| Field                                 | Type    | Notes                                 |
| ------------------------------------- | ------- | ------------------------------------- |
| `prompt`                              | string  | Required                              |
| `negative_prompt`                     | string  |                                       |
| `width`, `height`                     | int     | Default 512                           |
| `steps`                               | int     | Sampling steps                        |
| `cfg_scale`                           | number  | Guidance scale                        |
| `seed`                                | int     | -1 = random                           |
| `batch_size`                          | int     |                                       |
| `sampler_name`                        | string  | `euler_a`, `euler`, `dpm++ 2m`, `lcm` |
| `scheduler`                           | string  |                                       |
| `lora`                                | array   | `[{path, multiplier}]`                |
| `enable_hr`                           | boolean | Hires fix                             |
| `hr_scale`, `hr_steps`, `hr_upscaler` |         | Hires params                          |

**`POST /sdapi/v1/img2img`** — same + `init_images`, `mask`, `denoising_strength`.

**Discovery endpoints**: `GET /sdapi/v1/loras`, `/upscalers`, `/latent-upscale-modes`, `/samplers`, `/schedulers`, `/sd-models`, `/options`.

### 3. Native sdcpp API (`/sdcpp/v1/...`)

Async job-based API. `POST /sdcpp/v1/img_gen` → 202 with `{ id, status: "queued" }`. Poll `GET /sdcpp/v1/jobs/{id}`. Cancel: `POST /sdcpp/v1/jobs/{id}/cancel`.

Job fields: `prompt`, `negative_prompt`, `width`, `height`, `seed`, `batch_count`, `sample_params` (steps, method, scheduler, guidance), `lora_map`, `control_net`, `hires` params, `init_image`, `mask_image`, `clip_skip`, `output_format`.

**`GET /sdcpp/v1/capabilities`** — model info, supported modes, defaults, samplers, schedulers, LoRAs, limits.

## Integration Decision

| Use Case                  | Recommended API               |
| ------------------------- | ----------------------------- |
| Simple text-to-image      | OpenAI API                    |
| Full param control        | WebUI API                     |
| Background + UI feedback  | sdcpp API (async job polling) |
| Capability discovery      | sdcpp API                     |
| Image-to-image/inpainting | OpenAI or WebUI               |
| LoRA management           | WebUI API                     |

**MVP**: OpenAI API (minimal new code, shares shape with existing OpenAI-compatible gen flow).

## Error Handling

| Code | Meaning          | Action                |
| ---- | ---------------- | --------------------- |
| 400  | Bad request      | Fail, surface to user |
| 404  | Model not loaded | "model not available" |
| 429  | Queue full       | Retry with backoff    |
| 500  | Server error     | Retry up to `retries` |
| 503  | Loading model    | Retry with backoff    |

Retry: exponential backoff with jitter. Generation timeout: default 5 min (separate from connection timeout).

## Image Generation Presets

| Preset     | Steps | CFG | Resolution | Sampler    | Use Case           |
| ---------- | ----- | --- | ---------- | ---------- | ------------------ |
| `fast`     | 15    | 5.0 | 512×512    | `lcm`      | Quick drafts       |
| `balanced` | 25    | 7.0 | 1024×1024  | `euler_a`  | General purpose    |
| `quality`  | 40    | 8.0 | 1024×1024  | `dpm++ 2m` | Final output       |
| `detailed` | 50    | 9.0 | 1536×1536  | `euler`    | Maximum detail     |
| `anime`    | 30    | 7.5 | 1024×1024  | `euler_a`  | Anime/illustration |
| `photo`    | 35    | 7.0 | 1024×1024  | `dpm++ 2m` | Photorealistic     |

Resolution order: chat-level → global default (`balanced`).

## Integration with loop-lore

Generation steps: `["generate_text", "generate_image", "caption", "attach_asset"]`.
Image step: call sd-server → save via `assets/service.ts` → link via `asset_links` → return asset reference.

Cancellation: sdcpp async → `POST /sdcpp/v1/jobs/{id}/cancel`. OpenAI/WebUI sync → `AbortController`.

## Supported Model Families

SD 1.x/2.x, SDXL (incl. Illustrious, NoobAI, Pony), SD3/SD3.5, FLUX.1/FLUX.2, Krea 2, Ideogram 4, Qwen Image 2.0, Chroma, HiDream-O1, Wan 2.1/2.2 (video), LTX-2.3 (video+audio).

### Prompt Styles per Model

| Family            | Style                       | Token Limit |
| ----------------- | --------------------------- | ----------- |
| SD 1.x/2.x        | Comma-separated tags        | <75         |
| SDXL              | Descriptive paragraphs      | 77-150      |
| SDXL fine-tunes   | Booru tags + natural        | 77-150      |
| SD3/FLUX          | Detailed natural language   | 100-300     |
| Krea 2            | Natural + creativity slider | 100-300     |
| Ideogram 4        | JSON captions               | 100-300     |
| Qwen Image 2.0    | Multilingual, detailed      | 100-300     |
| Video (Wan/LTX-2) | Natural + motion            | 100-300     |

## LLM Prompt Templates for SD

When user triggers image gen from chat, LLM converts context to SD prompt per model profile:

| Family           | Format    | Key Trait                     |
| ---------------- | --------- | ----------------------------- |
| SD1/SD2/tags     | `tags`    | CLIP 75-token limit           |
| SDXL             | `tags`    | 150-token limit               |
| Illustrious/Noob | `tags`    | Danbooru vocabulary, CFG 3-6  |
| Pony             | `tags`    | Score tags required, CFG 6-8+ |
| SD3/FLUX         | `natural` | T5 tokenizer, long desc       |
| Krea 2           | `natural` | Low step count                |
| Ideogram 4       | `json`    | JSON caption format           |
| Qwen/Chroma      | `natural` | Long context, multilingual    |

Templates in `src/generation/prompt-templates/`. Detail levels: `instant` (~160 tokens), `balanced` (~320), `detailed` (~600).

## LoRA Integration

Methods: in-prompt injection (`<sd_cpp_extra_args>`), WebUI `lora` array, sdcpp `lora_map`. Store LoRA preferences in `chats.settings` or `actors.settings` JSON.

## ComfyUI Integration (Future)

Node-based workflow editor for complex pipelines (img2img + ControlNet + upscaling, video).
Key endpoints: `POST /prompt`, `GET /history/{prompt_id}`, `POST /interrupt`, `GET /object_info`, `/ws` (WebSocket progress).
Use when: complex multi-step needed. Not for simple text-to-image.

## ComfyUI Parameter Derivation (`src/generation/comfyui-params/`)

A workflow-library row's `TemplateParameter[]` derives from `[p]`-marked node titles in the saved UI-format workflow, typed by a pinned `/object_info` snapshot. Offline throughout.

- **Marking:** a node whose `title` starts with `[p]` exposes its unconnected widget inputs. A marked subgraph *instance* exposes its boundary pins instead (one parameter per pin, fanned out to the inner inputs at injection); marks inside a subgraph definition apply to every instance. The mark lives in `title`, so it survives the editor save round-trip verbatim. Optional label text after the prefix (`[p] Sampling steps`) becomes the parameter label.
- **Type mapping:** INT/FLOAT/NUMBER to `number` (min/max/step when the spec carries them), BOOLEAN to `boolean`, STRING to `string`, static COMBO to `select` (option-SOURCE `static`), folder-backed COMBO (checkpoints, UNets, CLIPs, VAEs, LoRAs, upscalers, watermark paths) to `string` with SOURCE `runtime` (options from live discovery, the LoRA-cache pattern), IMAGE sockets to `image` (asset-id upload path). Default is always the workflow's current widget value.
- **Sidecar (`<workflowId>.overrides.json`):** `{ "<param>": { "rename?", "hide?", "label?", "description?", "min?", "max?", "step?", "options?", "default?" } }`. Every target must name a derived parameter — unknown targets throw, never silently skip.
- **Injection:** whole-string `{{name}}` tokens written at the marked inputs of the converted API graph via `applyNodeOverrides` (unchanged), so `substituteWorkflow` preserves types and `uploadImageParams` keeps working. Linked or vanished inputs are skipped. Link-fed text inputs therefore cannot be bound this way, and repeated marks collide into `prompt`, `prompt_2`, … of which only `prompt` is auto-filled by the standard caller — see the multi-prompt rule under Workflow Preparation.
- **Idempotency:** re-derivation is INSERT-IF-CHANGED — pass the row's current parameters as `existing` and operator labels/descriptions win unless the sidecar touches that parameter. Fresh marks are added, vanished marks dropped.

## ComfyUI Workflow Preparation

Two files can describe one workflow: the UI save the operator edits and the API graph ComfyUI executes. `/prompt` accepts API format only, so the API graph is the runtime contract; it is a build artifact, never hand-edited.

- **Source:** `configs/workflows/originals/<id>-wf.json` (UI save) is the only hand-authored input. `configs/workflows/<id>-v1.json` is generated.
- **Cross-reference sync:** conversion validates classes against the pinned `/object_info` fixture. Refresh it from the running ComfyUI with `bun run comfyui:snapshot` after node-pack changes; catalog-only classes go in `configs/workflow-object-info/object-info.catalog-overlay.json`.
- **Build:** `bun run workflows:build` converts every non-empty original, restores `[p]`-marked placeholders and writes the API graphs.
- **Drift check:** `bun run workflows:check` rebuilds in memory and exits non-zero on a missing, stale or orphaned `<id>-v1.json`. The colocated test runs the same comparison in the check pipeline.
- **Seed precedence:** on boot, `originals/` is scanned before the top-level corpus. A non-empty original seeds its `<id>-v1` row first; the matching API file is then an INSERT-IF-ABSENT no-op (logged as an accepted fallback source). If the original cannot produce a row, the API file still seeds as fallback. API-format graphs under `configs/workflows/*.json` (including operator-added exports) remain accepted everywhere the UI-converted graphs are: seed fallback, file loader, and the drift check (which does not flag API-only exports).
- **Updating a running server (no restart):** after replacing workflow files on disk (pull / copy), an admin runs **Seed Now** (Admin → Workflows folder panel, `POST /api/v1/admin/comfyui-workflows/folder/seed`). The seed re-reads the disk sources in the same process: new files import, and a previously seeded row whose `prompt`/`negative_prompt` inputs are still empty strings is surgically re-bound — only those inputs, copied from the fresh source (UI original conversion first, API graph as fallback) — with any missing parameters merged in and the payload revalidated. Every other stored value (including operator edits and non-empty prompt literals) is preserved; the workflow registry is invalidated so the next generation request hydrates the refreshed row. Ceiling: an operator who deliberately emptied a prompt input gets it re-bound on the next seed (see the `ponytail:` note in `seed-parameters.ts`).
- **Substitution:** runtime substitution always targets the API graph (`substituteWorkflow` after `assertPlaceholdersResolved`). A UI file is converted before submission, never posted.
- **Multi-prompt rule:** text combination happens inside ComfyUI nodes (concatenation/joining nodes), never in loop-lore. Loop-lore binds one scalar `{{prompt}}` to every occurrence identically, with no concatenation of its own. Distinct fields need distinct placeholders: type `{{prompt}}` / `{{negative_prompt}}` literally into the widget in the UI original (the shipped pattern), or `[p]`-mark the node. `[p]` on multiple nodes yields `prompt`, `prompt_2`, … — but only `prompt` is auto-filled by the standard caller, so prefer distinct literal placeholders for distinct values. A link-fed text input cannot be `[p]`-marked or placeholder-bound: feed the text node instead and bind its unlinked widget.
- **Variant syntax:** loop-lore does not expand `{a|b}` variant syntax in production (`expandVariants` in `workflow-substitutor.ts` is opt-in and no production caller enables it); single-brace groups pass through verbatim because the placeholder regex requires `{{...}}`. ComfyUI core DynamicPrompts expands variants in the frontend on UI serialize only — direct API `/prompt` submissions (the loop-lore path) skip it. Expansion inside a workflow is done by a node (e.g. Impact Pack `ImpactWildcardProcessor`/`ImpactWildcardEncode`, nested and weighted; DaSiWa `DaSiWa_RandomStringPicker`, non-nested): loop-lore acknowledges and passes the text through only.
- **Batch:** request `n` (1..4, clamped at the route) wires to the ComfyUI latent `batch_size` through the `{{batch_size}}` placeholder: shipped image graphs bind it on their `EmptyLatentImage` widget, `generateComfyUI` passes `opts.n` as `batchSize`, and `buildSubstitutionVars` defaults/coerces it to 1, so an unbound graph fails closed via `assertPlaceholdersResolved` while a literal-only graph keeps its literal. API-format and UI-converted graphs behave identically here.
- **honkbox:** not in this path. `ComfyUIClient` posts to its own `baseUrl`; honkbox's ComfyUI jobs take template slots, not raw graphs.
- **Migration:** the generated corpus stays committed until the drift check, seed precedence and operator folders are proven; no removal is scheduled.

## Backend Preflight and Auto-Start Dispatch

`GET /api/v1/admin/backends/preflight` (`admin.system`, read-only) reports
available backend rows with config paths/URLs and mirrors `lolo backends --json`;
the dead ComfyUI KV backend rows were dropped. Auto-started ComfyUI and
sd.cpp providers are dispatched through the shared image-generation provider
selection, and `POST /api/v1/generation/openscad` submits a bounded parametric
box/cylinder prop job to Honkbox (501 when the capability is off; see
[Honkbox OpenSCAD guide](../../guide/honkbox-openscad.md)).

## Config

Env vars: `SDCPP_BASE_URL`, `SDCPP_API_FAMILY`, `SDCPP_DEFAULT_WIDTH/HEIGHT/STEPS/CFG`, `SDCPP_TIMEOUT`, `SDCPP_GENERATION_TIMEOUT`, `SDCPP_RETRIES`.

## References

- `stable-diffusion.cpp` upstream: https://github.com/leejet/stable-diffusion.cpp
- Server API: `../stable-diffusion.cpp/examples/server/api.md`
- Build: `../stable-diffusion.cpp/docs/build.md`
- Assets: `docs/spec/assets.md`
- Generation: `docs/spec/implementation.md#generation-module`
