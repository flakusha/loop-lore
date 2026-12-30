<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

# Browser Models

The web UI Settings → **Models** tab downloads small models into the browser
(IndexedDB) for opt-in local inference: eligible auxiliary tasks
(`prompt-improve`, `prompt-analyze`) run on-device so their prompts never
reach the server. Two sources exist: the **host catalog** (models the server
advertises at `GET /api/local-inference/manifest`) and **direct URL**
downloads (any `http(s)` model file URL with an optional SHA-256).

## Admin download policy

Admins control browser downloads via `generation.localModels` in the server
config file. Omitted fields mean allow.

```toml
[generation.localModels]
# Instance default. Default true when omitted.
allowDownloads = true

# Per-model overrides keyed by catalog id. Unknown ids are ignored.
[generation.localModels.models."Qwen2.5-0.5B-Instruct"]
allowDownload = false
```

Behavior:

- Blocked models disappear from the manifest, so policy-abiding clients
  cannot offer them.
- `allowDownloads = false` also removes the direct-URL form and catalog
  download buttons in the Models tab (advertised via
  `GET /api/local-inference/capability` → `downloadsAllowed`).
- The policy resolves once at route mount time: **config edits take effect
  on restart**.

### Model sources (`generation.localModels.sources`)

The same config gates server-side model acquisition and the browser catalog.
Absent `sources` means HuggingFace-only (`assertSourceEnabled` in
`src/config/model-sources.ts` defaults to `huggingface`; ModelScope, Hugging
Bay and OpenFace are off):

```yaml
generation:
  localModels:
    sources:
      huggingface: false
      modelscope: { enabled: true }
      huggingbay: { enabled: true }
      default: modelscope
```

`enabled` follows registry order (`huggingface`, `modelscope`, `huggingbay`,
`openface`); an explicit `default` that is disabled or unknown fails closed
(`default: null`). Request-time selection rejects disabled/unknown ids with
`invalid` (HTTP 400) rather than falling back to HuggingFace.
`GET /api/local-inference/capability` advertises the enabled set and default
as `modelSources` (with `enabledSources`/`defaultSource` aliases).

The browser manager (`src/frontend/alpine/model-manager.ts`) filters the
manifest catalog with `filterCatalogBySources` against those advertised sources
and `BROWSER_SOURCE_HOSTS` (`src/frontend/alpine/model-catalog.ts`), rewriting
file URLs to an enabled alternate where available. OpenFace (no browser HTTP
weights) and metadata-only Hugging Bay entries are dropped, never silently
redirected to HuggingFace. Full contract:
[`docs/spec/integrations/model-sources.md`](../spec/integrations/model-sources.md).

## Publishing GGUF splits (host guide)

Browsers cannot load files over the ~2GB `ArrayBuffer` cap, so large GGUF
models must ship as `llama-gguf-split` chunks. The downloader speaks the
following contract — publish to it and chunked entries download, resume
per-chunk, and probe clean:

- **Naming:** `<stem>-<index>-of-<total>.gguf` with 5-digit zero-padded
  sequence, e.g. `model-00001-of-00003.gguf` (exactly what `llama-gguf-split`
  produces).
- **Size class:** parts sized for parallel fetch, ≤512MB each:

  ```bash
  llama-gguf-split --split-max-size 512M model.gguf model
  ```

- **Checksums:** record per-chunk SHA-256 alongside sizes:

  ```bash
  sha256sum model-*.gguf
  ```

- **Manifest entry:** one entry per model, one file per chunk in any order
  (the downloader sorts 1..total itself and rejects incomplete sets):

  ```json
  {
    "id": "my-model-GGUF",
    "label": "My Model (llama.cpp)",
    "engine": "wllama-webgpu",
    "parameters": "7B",
    "quantization": "q4_0",
    "files": [
      {
        "name": "my-model-00001-of-00003.gguf",
        "url": "https://host.example.com/models/my-model-00001-of-00003.gguf",
        "sizeBytes": 536870912,
        "sha256": "<hex>"
      }
    ]
  }
  ```

- **Verification rule:** `sizeBytes`/`sha256` are enforced when present and
  recorded otherwise (same rule as single-file downloads). After the set
  completes, the downloader probes the first chunk's `GGUF` magic bytes —
  a wrong or truncated first chunk fails before the entry is treated as
  ready. In the UI a chunked entry renders as a single model with aggregate
  progress (`storedFiles(model.id) + '/' + model.files.length`).

## Scheduler config (llama-swap path)

When running against `llama-swap`, generation requests are planned to be
routed through a scheduler that enforces per-provider rate limits, priority
classes, and token budgets. One `ResourceManager` instance will be shared at
the `callWithFailover` sites; requests enter through a priority class
(defaulting to Normal) and are admitted based on budget and capacity. Field
names are normative in
[`docs/spec/generation-scheduler.md`](../spec/generation-scheduler.md).

For the full scheduling model, see [`docs/spec/generation-scheduler.md`](../spec/generation-scheduler.md).
For the epic driving this work, see [`epic-llm-request-scheduler.md`](../../.plan/epics/epic-llm-request-scheduler.md).

## Running two instances on one host (auto-start backends)

External backends bind fixed ports (ComfyUI `8188`, llama-swap/`8080`,
SD `7860`-class defaults), so a second loop-lore instance on the same host
cannot auto-start its own copy — it silently shares the first instance's
backend or fails to bind. For instance B, leave every
`generation.autoStart.*.enabled` off (or point `baseUrl`/ports at the
backend instance A already manages) and reach generation providers over
the network as usual. Each instance also holds an exclusive
`<instance-state-dir>/instance.lock` from boot to graceful shutdown, so
two processes accidentally deriving the same slug fail loud naming the
live holder pid instead of racing one database.

## llama-server router mode (auto-start without a model path)

`generation.autoStart.llamaCpp.modelPath` is optional. When it is omitted or
blank, auto-start launches `llama-server` in router mode (no `-m`/`-hf`),
serving cached model presets on demand; boot discovery
(`src/integrations/llama-server/{boot,discovery,binary-probe}.ts`) seeds model
capabilities and provider model limits from the running router, and a failed
probe warns without blocking provider registration. A non-blank `modelPath`
still selects one model (local GGUF path or `org/repo:quant` HuggingFace
reference).

`GET /api/admin/llama-server/status` (also mounted at `/api/v1`; `admin.system`)
reports `{ config: { enabled, port, modelPath, routerMode }, binary, router }`
— the configured mode, resolved binary introspection, and the live `/props` +
`/v1/models` router probe. The Local Models admin panel shows the mode, binary
details and discovered router models. The route is read-only: binary paths and
flags come from config, never HTTP input.

## llama-server slot persistence (auto-start)

`[generation.autoStart.llamaCpp].slotPersistence` (default: off) passes
`--slot-save-path <instance state dir>/llama-slots` to the auto-started
llama-server; the directory is created on demand under the per-instance
state dir, so two instances never share slot files. Loop-lore only
provisions the directory — slots are saved and restored per request via
llama-server's `POST /slots/{id}?action=save|restore`. Revisit trigger: pin
request `id_slot` values (and drive save/restore across restarts from
loop-lore) only if prompt-cache hit rates after restarts disappoint.

## llama-swap per-alias reasoning-effort variants

`configs/config.llama-swap-effort-variants.example.yaml` shows the recipe:
one weights copy served under three aliases (`<model>`, `<model>:low`,
`<model>:high`), with per-alias `filters.setParamsByID` mapping
`chat_template_kwargs.reasoning_effort` — no reload, no second GGUF. Aliases
win for static variants: the effort level is baked into the request path and
applies to every call on that alias. They lose for dynamic per-call levels:
routing per request to a different alias to change one field is clumsy, so
per-request `reasoning_effort` passthrough is the better tool there.
