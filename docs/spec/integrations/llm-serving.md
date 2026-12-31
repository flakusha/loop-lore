<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# LLM Serving Backend Integration

Backend LLM server options for loop-lore's generation module (`src/generation/`).

## Primary: llama-server

llama.cpp's HTTP server (`llama-server`) with OpenAI-compatible API.

### Build

### Start

Minimal: `llama-server -m model.gguf --port 3000 --ctx-size 8192`

Production example: add `-ctk/ctv iq4_nl`, `--swa-full`, `-fa on`, sampling params (temp, top-k, top-p, min-p, DRY, XTC, dynatemp, repeat-penalty, mirostat), `--spec-type` for speculative decoding, `--fit on`, `--cache-ram 49152`.

### OpenAI-Compatible Endpoints

| Endpoint                    | Purpose                    |
| --------------------------- | -------------------------- |
| `POST /v1/chat/completions` | Primary — chat completions |
| `POST /v1/completions`      | Legacy completions         |
| `POST /v1/embeddings`       | Text embeddings            |
| `GET /v1/models`            | List available models      |

Standard OpenAI request/response shape. Streaming via SSE with `data: {...}` chunks ending with `data: [DONE]`.

Note: the table above describes the server's API. On our side, chat completions go through the openai-compatible provider, while embeddings are served Ollama-native (`src/memory/embeddings.ts` via `embedDispatch`, model `nomic-embed-text`, override with `OLLAMA_BASE_URL`) — the openai-compatible provider reports `embeddings: false`.

### Extended llama.cpp Fields

| Server field | Purpose | Our support |
| --------------------------------------- | --------------------------------------------- | ----------------------------------------------------- |
| `reasoning_content` (response) | Thinking tokens (from streaming deltas) | Parsed in `providers/openai-compatible/core.ts` → `thinking` |
| `reasoning_budget` | Max thinking tokens before visible output | Typed end-to-end: route `reasoningBudget` → body `reasoning_budget` |
| `reasoning_format` | Thinking-tag extraction (`deepseek` splits thinking into `message.reasoning_content`) | Typed end-to-end: route `reasoningFormat` → body `reasoning_format`; pair with `reasoning_effort` levels + `timings.predicted_n` for per-level token counts |
| `grammar` | GBNF grammar for constrained generation | Typed end-to-end: route `grammar` → body `grammar` |
| `response_format` | `{ type: "json_schema", json_schema: {...} }` | Typed end-to-end: route `responseFormat` → body `response_format` |
| `dry_multiplier/base/allowed_length` | DRY repetition penalty | Typed end-to-end (`dryMultiplier/dryBase/dryAllowedLength`) |
| `dynatemp_range/exponent` | Dynamic temperature | Typed end-to-end (`dynatempRange/dynatempExponent`) |
| `min_p`, `typical_p`, `xtc_probability` | Advanced sampling | Typed end-to-end (`minP/typicalP/xtcProbability`, plus `topK/repeatPenalty`) |
| `cache_prompt` | Reuse cached prompt processing | Typed end-to-end: route `cachePrompt` → body `cache_prompt` |

How to send: camelCase fields on `POST /api/generation/generate` (`src/generation/generate-route/types.ts`) are mapped to snake_case body keys by the openai-compatible provider (`src/generation/providers/openai-compatible/http.ts`). Via HTTP only these typed fields are forwarded (the route layer drops unknown keys); other llama-server fields can be added the same way — the provider `params` index signature forwards unmapped keys verbatim for direct `GenerateRequest` callers.

### Task-Based Generation Presets

| Preset      | Temperature | Top-P | Top-K | Use Case                  |
| ----------- | ----------- | ----- | ----- | ------------------------- |
| `precise`   | 0.3         | 0.85  | 20    | Factual, code             |
| `balanced`  | 0.7         | 0.9   | 40    | General chat, roleplay    |
| `creative`  | 1.2         | 0.95  | 60    | Creative writing          |
| `narrative` | 0.9         | 0.92  | 40    | Storytelling, literary RP |
| `code`      | 0.2         | 0.8   | 10    | Code, structured output   |
| `roleplay`  | 1.0         | 0.95  | 40    | Character dialogue        |
| `concise`   | 0.5         | 0.85  | 20    | Short answers             |

Named presets are planned, not implemented — no preset selector exists in code (`generationPreset` appears nowhere in `src/`). The table values above are reference targets. Actual sampling resolution (`src/generation/assistant-tuning.ts`, wired in `generate-route/handler.ts`): explicit request value → per-chat `gm_config.assistantTuning` (temperature/maxTokens only) → provider default.

Prompt assembly is ordered sections, but not the `PromptSection[]` record shape named here (identifier/role/content/isSystem/isMarker/enabled) — that shape exists nowhere in `src/`. Actual mechanism: `SectionBuilder[]` objects (`name`/`enabled()`/`build()`) with `PRIORITY` trim ranks in `src/assistant/prompt/`, plus a `PromptSectionReport[]` (name/chars/tokens/dropped) breakdown, wired into generation via `PromptAssembler` in `src/generation/generate-route/build-prompt.ts`.

### Context Compression (MVP — implemented)

| File | Key Exports |
| ------------------------------------------- | --------------------------------------------- |
| `src/generation/context-window-config.ts` | `ContextWindowConfig`, `ContextMessage`, `SummarizeFn`/`TokenCountFn` types |
| `src/generation/context-compressor/` | `compress.ts` — `compressMessages()`; `strategies.ts` — sliding/truncate/summarize |
| `src/generation/context-compressor.test.ts` | 19 tests |

Strategies:

- `"sliding"` — keep last N verbatim, older LRU-drop
- `"truncate"` — drop oldest until budget fit, preserve min turns
- `"summarize"` — uses `SummarizeFn` when wired; falls back to sliding

System messages always preserved. Floor: never below 1 user+assistant turn.

### Error Handling

| Code     | Action                              |
| -------- | ----------------------------------- |
| 400      | Fail, no retry                      |
| 404      | Fail, no retry (default branch — no model-load retry in code) |
| 429      | Retry with exponential backoff      |
| 5xx      | Retry up to `retries`               |
| Timeout  | Abort, surface error                |
| SSE drop | No reconnect — read error throws (partial lost); abort surfaces accumulated content as `cancelled` |

### Policy Detection

Post-generation: `src/generation/policy-detector.ts` — ruleset (banned topics, regex, keywords). If flags → `status: "rejected"`, `visibility: "auto_hidden"`, `policy_analysis` populated.

### Health Check

`GET /v1/models` (via `GET /models` on the provider base URL) with timeout. Returns `"ok" | "degraded" | "down"` (`providers/openai-compatible/operations.ts` — empty list maps to `degraded`). On-demand only: `POST /api/generation/test-connection` and the admin provider scan — no startup/periodic poller exists in code.

### Decision models (`POST /v1/systemone`)

Native non-generative classifier transport (llama.cpp PR #29818): typed `choice` / `score` / `noul` questions answered with probabilities and zero generated text. `callAux` tries it first when the classifier role resolves to a configured model on an OpenAI-compatible base URL (`src/aux-pipeline/decision-client.ts`, questions from `decision-registry.ts` built off the task's label vocabulary); any failure — 400/501/502, timeout, unparseable body — falls back to the generative auxiliary path unchanged. Loopback only; no remote decision endpoint.

Request body: `{ model, state, questions }` where `questions` is an object keyed by question name; each value carries `type` plus `instructions` and a `criteria` map (choice/noul) or list (score). Answers return keyed by the same names. This is the upstream shape from PR #29818 / the System One API — a name-keyed object, not an array with `id` fields.

Upstream limits: a GGUF without `<arch>.decision.*` metadata answers 501; without a `systemone` chat template the server throws at load; options cap is per model family (52 openjev-style, up to 255 laya-style); probabilities are temperature-scaled and NOT calibrated, so confidence cutoffs live per model AND per quantization. Images need a loaded multimodal projector (the local llama-swap proxy 502s image payloads on this path while vision over chat completions works), video input is 400 upstream — the client sends text-only state, vision coverage stays on the generative path. Measured 2026-10-26 against the local proxy (`:7180`, `llama-d3-2b`): text `choice`+`noul` → 200, `output_tokens: 0`.

## Multi-Model: llama-swap

Reverse proxy managing multiple llama-server backends. Single OpenAI-compatible endpoint routing by `model` field.

Features: multi-model hot-swap, API key auth, `GET /v1/models` returns all configured, loading state injection via `reasoning_content`, `/running` endpoint, request capture, Prometheus `/metrics`, TTL auto-unload.

Config: external llama-swap YAML (no `ai-scripts/` directory exists in this repo). Benefits over direct llama-server: no restart for model swap, auth, loading state UI, model list, debugging.

### Helper Models (recipe: `configs/config.llama-swap.example.yaml`)

Persistent `helpers` group (`swap: false`, never evicted by other groups' loads). `unlisted` ids stay requestable but are hidden from `/v1/models`.

| Id | Purpose | llama-server flags |
| -- | ------- | ------------------ |
| `qwen3-embed-0.6B` | Embeddings (32k ctx) | `--embedding --pooling last -ub 8192` |
| `bge-reranker-v2-m3` | Reranking | `--reranking` |
| `llama-guard-3-1b` | Safety classification (chat completions; speaks its own policy format, not JSON) | — |
| `laya-en` / `laya-multi` | Classifier backbones — decision head is external (`laya_head.py`, token ids over `/embedding`) | `--embeddings --pooling none` |
| `comfyui_auto` | Fixed id for the upstream `/comfyui` passthrough | non-llama.cpp cmd |

llama-server serves `/v1/embeddings` and `/v1/rerank` (OpenAI-style) — it does not implement Ollama's `/api/embed`. Memory embeddings therefore have a transport switch (`src/memory/embeddings.ts`):

| Env | Default | Purpose |
| --- | ------- | ------- |
| `EMBEDDINGS_API` | `ollama` | `openai` targets `/v1/embeddings` (llama-swap / llama.cpp) |
| `EMBEDDINGS_BASE_URL` | `OLLAMA_BASE_URL` else `http://localhost:11434` | Embeddings endpoint base |
| `OLLAMA_EMBED_MODEL` | `nomic-embed-text` | Embedding model id |
| `RERANK_MODEL` | unset (off) | When set, `semanticRecall` reranks the cosine candidates via `/rerank`; any failure falls back to cosine order |
| `RERANK_BASE_URL` | `EMBEDDINGS_BASE_URL` | Rerank endpoint base |

### ComfyUI via the `/comfyui` Passthrough

Upstream llama-swap binds the fixed `comfyui_auto` model id to `/comfyui` + `/comfyui/{path}`; `compatibility.ignoreWebsockets: true` keeps `/ws` out of swap/TTL accounting. `ComfyUIClient` (`src/generation/providers/comfyui.ts`) only uses plain HTTP paths (`/prompt`, `/history/{id}`, `/view`, `/upload`, `/object_info`), so pointing the ComfyUI provider `baseUrl` at `http://<swap-host>:<port>/comfyui` routes image generation through the proxy with no code change. Browser `/ws` consumers are the only traffic that never wakes the model.

### Pre-dispatch per-model unload (video renders on the weak box)

Before a render the video serial gate calls `releaseModelsForRender`
(`src/llm/llama-swap-release.ts`) — the ONE usable endpoint is
`POST {base}/api/models/unload/{model}` for exactly one model id; the
signature makes "unload everything" inexpressible.

Eviction set = running LLM model ids from a fresh `GET {base}/running`
(minus `comfyui_auto` BY CONSTRUCTION — the `/comfyui` proxy entry never
appears in the unload path; proxy-served entries hold no local VRAM but are
unloaded anyway: their 404 is a continue-case and the filter would need
upstream shape guarantees we do not have). Never cached across awaits.
Sequence: enumerate → one POST per id (parallel via `Promise.allSettled`) → bounded drain poll
(fixed 30s deadline: the max recommended per-model `unloadTimeout` plus
margin) → submit the render. Both 404 shapes (`model not found`,
`no local server found for requested model`) continue; any other failure is
a warned, non-fatal no-op — the render proceeds.

Never call: `GET /unload`, `POST /api/models/unload` (both unload ALL local
processes, `comfyui_auto` included), `POST /api/models/pause` (unloads all
AND 503s every local endpoint including `/comfyui/` until resume).

Two deployment requirements: (1) the swap config MUST register `comfyui_auto`
(see `configs/config.llama-swap.example.yaml`) or `/comfyui/` answers
`404 local model comfyui_auto not found`; (2) unauthenticated use targets a
loopback-bound instance only (refused otherwise); pass the instance
credential via `apiKey` (Bearer) when the deployment requires one.

Sibling hygiene: keep the ComfyUI `comfyui_llama_swap` node's
`unload_after_generate` FALSE in render workflows — it fires the blunt
global `GET /unload` on both success and error paths. Recommendation only:
that node lives in another repository (no patch from here).

Race semantics: an evicted model's waiters/queued requests fail with
`"<router>: model unloaded"`; do NOT retry the LLM call before the render
completes. Stale browser tabs on an unloaded ComfyUI see a benign `409`;
interacting restarts the model.

### Optional native cosine top-k

The `packages/core` native `cosine.ts` module uses the optional cdylib export
`ll_cosine_topk` (ABI 0.5.0) for batch cosine scoring once a matrix reaches
`COSINE_FFI_MIN_ROWS`, and otherwise uses the pure-TS fallback. The feature is
default-off in the shipped native build: a missing cosine symbol retries the
core symbol table so blake3/zstd/gguf keep working.

## vLLM Integration

High-throughput GPU serving with PagedAttention, continuous batching, tensor parallelism.
OpenAI-compatible, so it works today through an `openaiCompatible` provider instance pointed at the vLLM server. No native vLLM adapter exists; the `vllm` backend row in `lolo backends` / `GET /api/admin/backends/preflight` is advise-only (health probe + install hint).

| vs llama-server | llama-server             | vLLM                         |
| --------------- | ------------------------ | ---------------------------- |
| Hardware        | CPU, Vulkan, Metal, CUDA | CUDA only                    |
| Model format    | GGUF                     | SafeTensors, GGUF            |
| Throughput      | Good                     | Higher (continuous batching) |
| Setup           | Simple                   | Requires CUDA + Python       |

## Other LLM Integrations (Future)

Ollama (OpenAI-compatible mode via /v1) and LM Studio, text-generation-webui, KoboldCpp, LocalAI, Mistral API, Groq, Together AI, Fireworks AI (Tier-1 — supported via openaiCompatible config entries; OpenRouter ships as a commented example in `configs/config.generation.example.toml`). Mistral API, Groq, and others already work as openaiCompatible instances.

Google AI (Gemini) has no native adapter (FEAT-077, TASK-gemini-provider.md, Not Started) — reach it two ways: an `openaiCompatible` instance pointed at OpenRouter with a `google/gemini-*` model id (`:free`-suffixed ids work with no code change), or the `antigravity` ACP harness flavor driving `agy acp` (`harness.acp.profiles[]` with `harness: "antigravity"`; subscription-backed, ToS-acknowledgement-gated like codex).

Anthropic native API and Ollama native API are implemented (src/generation/providers/anthropic/, src/generation/providers/ollama-native/).

AWS Bedrock remains a schema-only item awaiting TASK-native-aws-bedrock-adapter.md (SigV4/ConverseStream; OpenAI-compat family is the alternate entry mode).

## Config

Env vars (`src/config/load/env.ts` — `LLAMACPP_*` does not exist in code): `LLM_PROVIDER_BASE_URL` (creates a `default` provider entry when set), `LLM_PROVIDER_NAME`/`LLM_PROVIDER_LABEL`/`LLM_PROVIDER_API_KEY`/`LLM_PROVIDER_MODEL`, `LLM_PROVIDER_TIMEOUT` (default 30000ms), `LLM_PROVIDER_RETRIES` (default 3), `LLM_PROVIDER_ALLOW_USER_KEY` (unset → true; enabled only by `true`/`1`/`on`/`yes` — every other present value, including `false`/`0`/`off`/`no` and unrecognised input, denies user keys), `LLM_DEFAULT_PROVIDER`.

Server lifecycle is external by default (llama-server start script, systemd or container). Optionally `generation.autoStart.llamaCpp` spawns a managed local llama-server; omitting `modelPath` launches router mode serving cached presets on demand, with `GET /api/admin/llama-server/status` reporting mode, binary and live router models. See [local-models guide](../../guide/local-models.md).

### Model Roles

A model role names the provider + model used for one class of work. Roles resolve DB override → config `generation.modelRoles.<role>` → server default (`src/admin/model-roles.ts`), and are assignable per role from the admin panel (PUT `/api/admin/model-roles/:role`). Roles currently exposed there: `main`, `auxiliary`, `captioning`, `classifier`, `translator`, `rerank`.

`generation.autorouteScenario` is the ranking switch (`general`, `chat`, `coding`, `local`, `observed`). When a role has no DB override or config assignment, `resolveModelRole` picks the highest-ranked configured default model from `model_rankings`; explicit role assignments still win. The chat turn reaches that chain through `resolveGenerateTarget` (`src/generation/generate-route/resolve-options.ts`) when the request pins neither provider nor model; a client-pinned provider/model always wins. Retry order is provider-level failover (`buildFailoverList`), not a per-model ranked chain. Provider-side autorouting needs no loop-lore switch: set an OpenAI-compatible instance's `model` to that provider's router id (for example `openrouter/auto`).

Ranking rows are refreshed through the existing idempotent writers (`recordRanking` in `src/models/rankings.ts`): board imports (`src/models/boards-shared.ts`), llmfit fits (`src/models/llmfit-fit.ts`) and local reaction grades (`src/models/reaction-grade.ts`). Re-ingest is a no-op for an unchanged `(scope, scope_key, subject_key, metric, source, observed_at)` tuple; `latestRankings` takes the newest `observed_at` and `recommendScenarioModel` skips rows whose `expires_at` has passed, so stale rows stop steering autoroute without a config change. The nightly `models.rankings-prune` cron job removes old `measured` rows. The active scenario and each role's chosen `source` (`db`, `config`, `ranking`, `default`) are reported by `GET /api/admin/model-roles` and logged at debug on resolution.

The `translator` role selects the model for `/translate`, its `/tl` alias, and per-chat auto-translate. **Unset (or set without both provider and model), it resolves to the general model** — resolved through the `main` role, so a `main` override is honoured. The rule lives in one place, `resolveTranslatorRole` (`src/generation/translator-role.ts`); callers must not re-implement `translator ?? general`.

Config env vars (manual overrides in `src/config/schema-class/env-map.ts`): `LLM_TRANSLATOR_PROVIDER`, `LLM_TRANSLATOR_MODEL`.

A `translator` naming an unregistered provider is not silently swapped for another model: the translation degrades to the untranslated original (auto-translate) or the local-heuristic note (`/translate`), with a warn log.

The `rerank` role selects the cross-encoder for memory reranking. Only an explicit DB override or config assignment is used; when unset, rerank keeps its `RERANK_MODEL` env fallback and fail-open behaviour. The `general` autoroute scenario never supplies a rerank model.

## Honkbox scoped keys and 403 responses

Honkbox checks scope by route family (its `required_scope` rule): admin families first for every verb, then any non-GET is `write` and GET is `read`. `POST /v1/content-urls` needs both `write` and `read` because it mints a signed read credential. The 403 body names the missing scope (`Missing required scope: <scope>`, code `insufficient_scope`); loop-lore maps it to `HonkboxScopeError` with that name and never interpolates the key (`src/integrations/honkbox/provider.ts`, `blender.ts`, `openscad.ts`). `GET /v1/capabilities` reports whether scoped keys are enabled and which scope consumers exist; that is advertisement, not a grant for this key.

| Loop-lore use | Honkbox route family | Required scope |
| ------------- | -------------------- | -------------- |
| Chat / auxiliary calls, embeddings | `POST /v1/chat/completions`, `POST /v1/embeddings` | `write` |
| Model list, capability probe | `GET /v1/models`, `GET /v1/capabilities` | `read` |
| Job list, event stream | `GET /v1/jobs*`, `GET /v1/events` | `read` |
| Image / video / mesh / Blender / OpenSCAD submit, job cancel | non-GET `/v1/images/*`, `/v1/jobs*`, `/v1/mesh/reroute`, `/v1/blender/*`, `/v1/openscad/*` | `write` |
| Signed content URLs | `POST /v1/content-urls` | `write` + `read` |
| Config, downloads, external tools, catalog refresh | `/v1/config*`, `/api/config*`, `/v1/downloads*`, `/v1/external-tools*`, `/v1/models/refresh` (any verb) | `admin` |
| Audio, rerank and every route outside those families | e.g. `/v1/audio/*`, `/v1/rerank` | **unknown** — check the upstream `required_scope` rule and `[[auth.scopes]]` grants |

Unknown rows are deliberate: loop-lore has no mapping for them, so read the 403 body rather than assuming a scope from the OpenAI-compatible path.

### Honkbox managed-download credentials

Managed downloads (`/v1/downloads*`) carry provider credentials by NAME only. `tokenEnv` on the admin create body is the name of a honkbox env var (`[A-Z_][A-Z0-9_]*`), never a value; loop-lore validates the shape and forwards it as `token_env` (`src/validation/schemas/admin.ts:329-362`, `src/integrations/honkbox/downloads.ts:22-23`, `:274`). The shared list of conventional names lives in `HONKBOX_DOWNLOAD_TOKEN_ENVS` (`src/integrations/honkbox/downloads.ts`). There is deliberately no raw-token field on this surface.

| Conventional name | Honkbox provider / trigger | Honkbox default knob |
| ----------------- | -------------------------- | -------------------- |
| `HF_TOKEN` | `hf` | `[downloads] hf_token_env` |
| `CIVITAI_TOKEN` | `direct` (or `llama_server`) download whose URL host is `civitai.com` | `[downloads] civitai_token_env` |
| `GITHUB_TOKEN` | `github_release` | `[downloads] github_token_env` |
| `MODELSCOPE_TOKEN` | `model_scope` | `[downloads] modelscope_token_env` |
| `ZENODO_TOKEN` | `zenodo` | `[downloads] zenodo_token_env` |

Direct model acquisition (`src/generation/model-acquisition/`) reads its own per-source credential env names: `HF_TOKEN` (`huggingface`), `MODELSCOPE_TOKEN` (`modelscope`), `HUGGINGBAY_API_KEY` (`huggingbay`), and none for `openface` (manifest-only handoff). See `model-sources.md`.

The values live in honkbox's env file or process environment, never in loop-lore config. Point honkbox at the env file with `generation.autoStart.honkbox.envFile` (forwarded as `--env-file`; `packages/core/src/config/schema/auto-start.ts:213-216`, `src/services/server-external-manager/start-honkbox.ts:86-87`). Honkbox resolves a name from real process env first, then the env file, at fetch time only. When `token_env` is omitted, honkbox applies the provider default above (each overridable with `HONKBOX_DOWNLOADS_<PROVIDER>_TOKEN_ENV`).

Two cautions:

- An ambient `GITHUB_TOKEN` (for example the one CI provides) is picked up implicitly for `github_release` downloads when `token_env` is omitted. Pass an explicit `token_env` when the credential must be deliberate.
- `HF_TOKEN` is also read directly, from process env only, by honkbox's image-to-3D idol route, so an env-file-only token works for downloads but not there. `HONKBOX_HF_TOKEN` is a separate direct read in the provenance-refresh path.

On a cross-host redirect honkbox drops the credential and records `auth_dropped: "cross_host_redirect"` on the download state; the value is never logged or echoed.

### Honkbox endpoint precedence and boot audio

All honkbox clients resolve the endpoint through one shared module
(`src/integrations/honkbox/endpoint.ts:42-90`): file config (`openaiCompatible`
entry named `honkbox`) > stored server provider > `HONKBOX_BASE_URL`/
`HONKBOX_API_KEY` > enabled `generation.autoStart.honkbox` (loopback
`http://127.0.0.1:<port>/v1`, default port 9010). `resolveHonkboxEndpointSync`
covers file/env/autoStart for callers without a database; the async variant
adds the stored provider. Honkbox auto-start and its DB capability seed live
in `src/server/init-auto-start-honkbox.ts`, split out of
`src/server/init-auto-start.ts`.

`ensureAudioProviders` (`src/generation/audio/engine.ts:120-136`) resolves
that same endpoint (including stored providers and autoStart), probes
capabilities, and registers honkbox TTS/STT only when `audio_cpp` is enabled;
`src/server/init-background-services.ts:134` calls it once after auto-start
settles with `cacheOnly: true` so boot reuses the cached probe instead of
blocking on a fresh network request. Auto-started llama-swap now seeds its
provider model and `defaultModels` from the first model in the effective YAML
(`readConfiguredLlamaSwapModels`, `src/server/init-auto-start.ts:111-137`)
rather than the literal `llama-swap` model id.

### Honkbox OpenAI-compatible surfaces

Which honkbox OpenAI-shaped endpoints loop-lore can reach by configuration alone, audited against `src/` (no live probing; statuses are config-surface facts, not reachability guarantees). `works by config` means an existing loop-lore knob can point the existing client at honkbox today.

| Endpoint | Required request fields | Auth header | Response shape | Loop-lore config path + source | Status |
| -------- | ----------------------- | ----------- | -------------- | ------------------------------ | ------ |
| `POST /v1/chat/completions` | `model`, `messages` (+ sampling params) | Bearer `apiKey` when configured | OpenAI chat completion (SSE-capable) | `openaiCompatible` provider instance named `honkbox` (`src/integrations/honkbox/endpoint.ts:19,42-90`); dedicated setup + dispatch (`src/integrations/honkbox/provider.ts:212`, `:267-269`) | works by config |
| `POST /v1/embeddings` | `model`, `input` | Bearer only via `E2E_EMBEDDINGS_KEY` (else `BYOK_E2E_API_KEY` off-loopback) | `data[0].embedding` vector | `EMBEDDINGS_API=openai` + `EMBEDDINGS_BASE_URL` (`src/memory/embed-provider.ts:53-56`, `:214-217`; wire `:155-185`) | works by config |
| `POST /v1/rerank` | `model`, `query`, `documents`, `top_n` | None sent off the openrouter path — scoped-key honkbox needs an adapter | `results[]` `{index, score}` (`relevance_score` also accepted) | `RERANK_BASE_URL=<honkbox>/v1` + `RERANK_MODEL` (`src/memory/rerank.ts:100-103`, `:123`, `:152-155`; honkbox `score` shape `:14-16`) | works by config |
| `POST /v1/audio/transcriptions` | multipart `file` + `response_format` (`srt`/`vtt`); optional `model`/`language`/`sample_rate` | Bearer `apiKey` when configured | Subtitle text (srt/vtt) | Honkbox STT provider (`src/generation/audio/providers/honkbox-stt.ts:206-218`) via `openaiCompatible` entry named `honkbox` or `HONKBOX_BASE_URL`/`HONKBOX_API_KEY`, gated on `audio_cpp` (`src/generation/audio/engine.ts:44-50`, `:120-136`) | works by config |
| `POST /v1/audio/speech` | `model`, `input`, optional `voice`, `response_format` | Bearer (required by the loop-lore client) | Raw audio bytes | Generic TTS provider with `BYOK_E2E_BASE_URL=<honkbox>/v1` (`src/generation/audio/providers/openrouter-tts.ts:65`, `:81-97`); the dedicated honkbox TTS provider uses `/v1/synthesize` instead (`src/generation/audio/providers/honkbox-tts.ts:5`) | works by config |
| `GET /v1/audio/voices` | — | — | — | None: no client or config path in `src/` (no `audio/voices` reference anywhere) | unknown |
| `POST /v1/images/generations` | `prompt` (+ `model`, size, steps/cfg via the request-body builder) | Bearer `apiKey` when configured, plus `X-Honkbox-Delivery: artifact` on the delivery path | Artifact DTOs (`artifacts[]`) consumed by ingest, or inline image via the openai engine | Endpoint resolution (`src/integrations/honkbox/endpoint.ts:42-90`); dispatch (`src/integrations/honkbox/provider.ts:349-356`, body `src/integrations/honkbox/image-request.ts:174`; caller `src/generation/honkbox-image-dispatch.ts:65-82`) | works by config |

Notes: the embeddings row has no dedicated honkbox client — reachability is entirely the generic OpenAI embeddings transport above. Rerank works by config only against an unauthenticated honkbox (no Bearer is sent unless the rerank provider resolves to openrouter, `src/memory/rerank.ts:146`).

## References

- llama.cpp: https://github.com/ggml-org/llama.cpp
- llama-server README: `../llama.cpp/tools/server/README.md`
- `src/generation/gen-types-options.ts` — `GenerationOptions`
- `src/generation/gen-types-results.ts` — `GenerationResult.thinking`
- `src/generation/cancellation-manager.ts` — active gen tracking
- `src/generation/step-pipeline.ts` — multi-step orchestration
