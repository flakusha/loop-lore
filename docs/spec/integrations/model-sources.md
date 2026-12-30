<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# Model Acquisition Sources

Selectable weight hosts for server-side ComfyUI model downloads. The default
source is HuggingFace; ModelScope and Hugging Bay are direct alternatives.
OpenFace is a read-only manifest/catalog handoff only. `Civitai` has no client
in loop-lore and is not an adapter.

**Status:** Phases 1–2 (source abstraction, ModelScope, Hugging Bay) are
implemented in `src/generation/model-acquisition/`. The OpenFace adapter is
manifest-only (in-flight). Source enable/disable config + capability payload
(phase 3) and browser catalog/wllama mapping (phase 5) are in-flight contract
below, not yet on `dev`.

> **Precedence:** `src/` code, `AGENTS.md` and generated schemas win over this
> page. Section status markers below distinguish shipped adapters from
> planned/in-flight contracts.

## Source abstraction

`src/generation/model-acquisition/source.ts` owns the registry contract; one
adapter per host implements it.

- `ModelSourceId` — `"huggingface" | "modelscope" | "huggingbay"` today;
  `"openface"` is added by the OpenFace manifest-only adapter.
- `MODEL_SOURCE_IDS` — registry order constant used for validation and
  advertised source ordering.
- `isModelSourceId(value)` — type guard over `MODEL_SOURCE_IDS`.
- `getModelSource(id)` — returns the adapter for a supported id.

`ModelSource` members:

| Member | Contract |
| --- | --- |
| `id` | `ModelSourceId` |
| `defaultRevision` | revision used when the request omits one |
| `tokenEnv` | env var name holding this source's credential |
| `hostLabel` | human label used in error messages |
| `assertRepo(repo)` | normalizes/validates `owner/name` |
| `normalizeRevision(revision)` | validates/defaults branch, tag or commit |
| `resolveUrl(repo, revision, path)` | canonical file URL for redirect-policy downloads |
| `isAllowedHost(host)` | host allowlist predicate for API/CDN hops |
| `isAuthHost(host)` | only host allowed to receive the credential header |
| `list(opts)` | repo listing as `SourceListResult` |
| `openFile?(opts)` | optional source-specific stream opener returning `SourceOpenResult` |

Data types:

- `SourceFileEntry` — `{ path, sizeBytes?, sha256? }` (repo-relative POSIX
  path; SHA-256 is lowercase hex when the source reports it).
- `SourceListOptions` — `{ repo, revision?, token?, fetchImpl?, signal? }`.
- `SourceListResult` — `{ ok: true, files, revision }` (effective revision) or
  `{ ok: false, error, status? }`; listing failures are values, not throws.
- `SourceOpenOptions` — `{ repo, revision, path, token?, fetchImpl?, signal? }`.
- `SourceOpenResult` — `{ response, onVerified? }`; `response` is the live
  stream to copy and `onVerified` runs after local size/SHA-256 verification
  and atomic rename (Hugging Bay completion report).

`downloadSourceFiles` (`direct-download.ts`) takes an optional `source`
(default `huggingface`) and drives `list`/`resolveUrl`/`openFile` with the
host allowlist and credential-scoping policy. `service.ts` carries `source`
on request, plan and job view; `planRequest` defaults to `huggingface` and
rejects an unknown id with error code `invalid`.

## Supported sources

| Source | Status | Default revision | Listing / download mechanism | Credential env |
| --- | --- | --- | --- | --- |
| `huggingface` | Shipped (default) | `main` | HF API repo tree listing; `resolve/{revision}/{path}` canonical URL + same-provider CDN redirects | `HF_TOKEN` |
| `modelscope` | Shipped | `master` | `/api/v1/models/{repo}/repo/files` listing (blob rows); download URL `/api/v1/models/{repo}/repo?Revision=&FilePath=` | `MODELSCOPE_TOKEN` |
| `huggingbay` | Shipped | `main` | `/api/v1/resolve` → `/api/v1/artifacts/{id}/download-plan`; requires `serve.downloadReady` and per-file `downloadUrl`; 302 signed URL + completion report | `HUGGINGBAY_API_KEY` (optional) |
| `openface` | In-flight (read-only handoff) | — | Manifest/catalog lookup only; no server HTTP byte transport, no external `openface` CLI invocation | none |

Notes:

- **HuggingFace** — the historical path; honkbox managed downloads are
  preferred only for this source when honkbox hosts the repo.
- **ModelScope** — accepts the same `owner/name` repo shape; listing maps
  `Path`/`Size`/`Sha256` and rejects unsafe paths. `Authorization: Bearer`
  goes to `modelscope.cn` only. Repo listing has no cursor pagination beyond
  the upstream API cap (`ponytail` marker in `modelscope-source.ts`).
- **Hugging Bay** — a catalog + verified mirror, not a full host: artifacts
  without hosted bytes fail with a clear "no hosted bytes" error and a
  `serveVerdict` hint. The flow opens the plan's `downloadUrl`
  (`/api/downloads/...`), follows the 302 to a signed URL, refreshes once on
  403/expiry, streams, verifies SHA-256 + size, renames atomically, then
  `POST`s the completion report to `/api/download-completions/{id}/{path}`
  with `X-Hugging-Bay-Completion-Token`. A completion-report failure surfaces
  as a job error; the verified local file stays in place.
- **OpenFace** — permanent archive whose bytes move over BitTorrent/WebSeeds
  or the external `openface` CLI. Loop-lore treats it as catalog/manifest
  lookup and handoff: plans list file paths/SHA-256 and mark bytes as external
  handoff (e.g. torrent `infohash_v2` in notes). No HTTP byte stream is
  served and no subprocess is spawned.

## Token environment variables

Direct acquisition reads each source's token from process env / the existing
env seam; tokens are never echoed in responses, errors, logs or progress
events.

| Env var | Source | Header / scope |
| --- | --- | --- |
| `HF_TOKEN` | `huggingface` | `Authorization: Bearer` to `huggingface.co` only |
| `MODELSCOPE_TOKEN` | `modelscope` | `Authorization: Bearer` to `modelscope.cn` only |
| `HUGGINGBAY_API_KEY` | `huggingbay` | optional `Authorization: Bearer` to `huggingbay.xyz`; completion POST also carries `X-Hugging-Bay-Completion-Token` from the 302 |
| — | `openface` | none (no credential read) |

`HF_TOKEN` / `MODELSCOPE_TOKEN` are also conventional honkbox provider env
names; see `llm-serving.md` for the honkbox managed-download credential list.

## Host allowlist and redirect security

- **HTTPS-only** for every acquisition hop (`openSourceStream` and the
  Hugging Bay signed-URL fetch both reject non-`https:` URLs).
- **Per-source host allowlist** — exact host or subdomain of the allowed
  hosts:
  - `huggingface`: `huggingface.co`, `hf.co`
  - `modelscope`: `modelscope.cn`, `modelscope.com`
  - `huggingbay`: `huggingbay.xyz` (the 302 signed CDN URL must be `https`
    but is not host-allowlisted by design — it carries a source-signed URL and
    receives no credential)
- **Manual redirects** — `safeFetch` runs with `redirect: "manual"`; the
  downloader follows at most a bounded number of hops and re-checks the
  protocol + `isAllowedHost` on every hop, so a resolved URL cannot steer a
  fetch to an arbitrary origin (SSRF host guard).
- **Credential scoping** — the bearer token is attached only when the hop
  equals the source's `isAuthHost` (API host); cross-host CDN redirects drop
  the auth header and rely on the signed URL. Credentials never appear in
  URLs or error text.
- **Path safety** — repo paths are validated (`assertHfRepoPath`/repo guard)
  before listing entries are accepted or destination files are resolved under
  the ComfyUI models root; downloads write to a temp file and rename atomically
  after size/SHA-256 verification.

## Config selection (phase 3, in-flight contract)

`generation.localModels.sources` in
`packages/core/src/config/schema/generation.ts`:

```yaml
generation:
  localModels:
    sources:
      huggingface: false
      modelscope: true
      huggingbay:
        enabled: true
      default: modelscope
```

- Type: `ModelSourcesConfig = Partial<Record<ModelSourceId, ModelSourceToggle>> & { default?: ModelSourceId }`,
  where `ModelSourceToggle = boolean | { enabled?: boolean }`.
- Absent `sources` (or absent field): `enabled = ["huggingface"]`,
  `default = "huggingface"` — backward compatible.
- Non-HuggingFace sources default off; opt in with `true` or
  `{ enabled: true }`.
- `default` omitted → first enabled source in registry order.
- Explicit `default` that is disabled or unknown → effective `default: null`
  (fail-closed; no silent switch to another source).
- Request-time selection rejects an unknown or disabled source with error code
  `invalid` (HTTP 400) and never falls back to HuggingFace or honkbox.
  Disabling `huggingface` also disables the honkbox HF handoff.
- Resolver helpers live in `src/config/model-sources.ts`:
  `resolveModelSources`, `resolveEnabledSources`, `defaultModelSource`,
  `assertSourceEnabled`.
- Boot-time schema validation does not reject an explicit `default` pointing
  at a disabled/unknown source; the resolver fails closed instead.

### Capability payload (phase 3, in-flight contract)

`GET /api/local-inference/capability` (and its `/api/v1` alias) adds:

```json
{
  "modelSources": { "enabled": ["huggingface"], "default": "huggingface" },
  "enabledSources": ["huggingface"],
  "defaultSource": "huggingface"
}
```

- `modelSources` is the canonical nested contract; `enabledSources` and
  `defaultSource` are flat aliases of the same values.
- `enabled` follows `MODEL_SOURCE_IDS` registry order; `default` is the
  effective default enabled source or `null` when none is enabled.
- Existing fields (`optInSupported`, `defaultOptIn`, `downloadsAllowed`,
  `eligibleTasks`, `localOnlyLevels`) are unchanged. No tokens or env names
  are exposed.

## Admin model-download API

Routes are mounted at `/api/v1`, guarded by `admin.system`:

| Route | Purpose |
| --- | --- |
| `POST /api/v1/admin/model-downloads/plan` | Dry-run plan for `source`/`repo`/`role`/file selectors |
| `POST /api/v1/admin/model-downloads` | Start a direct download job (or honkbox-managed HF job) |
| `GET /api/v1/admin/model-downloads` | List known jobs |
| `GET /api/v1/admin/model-downloads/:id` | Poll one job |
| `DELETE /api/v1/admin/model-downloads/:id` | Cancel a job |

`source` field contract (`src/validation/schemas/model-download.ts`):

- Plan and start requests: optional `source` enum, default `huggingface`.
  Unknown/disabled sources fail with `invalid` → HTTP 400 (no fetch, no
  fallback).
- Plan response: required `source` (`huggingface|modelscope|huggingbay` today;
  `openface` joins the enum with its manifest-only adapter); `revision` is the
  effective revision (`main`/`master`); `backend` stays `"direct" | "honkbox"`
  (`direct` covers all non-honkbox sources).
- Job view (`GET`/list/`DELETE`): carries `source` alongside state, files and
  byte counters.
- **OpenFace handoff:** the plan lists manifest files/SHA-256 and surfaces
  torrent/CLI handoff notes; there is no byte-download job (no HTTP stream, no
  external CLI). Start requests for an OpenFace manifest-only target do not
  stream weights.

Honkbox managed downloads remain HuggingFace-only in this wave; a honkbox
ModelScope provider pass-through is a follow-up, not part of direct routing.

## Browser catalog / wllama source mapping (phase 5, in-flight plan)

Current browser-local downloads (`src/inference/manifest.ts`,
`src/frontend/alpine/wllama-engine.worker.ts`, `model-catalog.ts`,
`model-manager.ts`, `model-downloader.ts`) hardcode `huggingface.co` URLs.
Phase 5 maps them onto the source selection contract:

- Manifest catalog entries carry optional per-source/alternate URL mapping
  (ModelScope resolve / Hugging Bay hosted files where available), defaulting
  to today's HuggingFace URLs.
- Disabled sources hide or mark HF-only entries unavailable without breaking
  existing catalog consumers.
- `wllama-engine.worker.ts` builds its `directUrl` from a configurable source
  base / catalog file URL instead of a hardcoded `https://huggingface.co/...`;
  the default output stays byte-equivalent to today.
- `model-catalog.ts` / `model-manager.ts` respect the advertised source gating
  and show an unavailable / source-not-browser-hosted state (OpenFace,
  metadata-only Hugging Bay) without injecting HTML or silently falling back
  to HF.

## Known limitations

- **HF metadata reads unchanged** — news/boards/leaderboards/weight-confirm
  feeds (`src/models/news.ts`, `boards-*.ts`, `weight-confirm.ts`) still target
  HuggingFace endpoints; disabling HuggingFace server downloads does not
  rewrite those reads.
- **No OpenFace byte transport** — no BitTorrent dependency, no external
  `openface` CLI subprocess; only manifest/catalog handoff.
- **Hugging Bay resume** — the signed URL is refreshed once before streaming
  on 403/expiry; there is no mid-stream reopen/Range resume.
- **No UI source selector** — acquisition is admin API/docs-only; no frontend
  component calls `/admin/model-downloads` yet.
- **Browser downloads stay HF by default** — disabling a server source does
  not migrate browser catalog URLs until phase 5.
- **ModelScope listing cap** — no pagination beyond the upstream repo-files
  API limit.
- **Civitai** — no client or adapter exists; only a future adapter behind the
  same `ModelSource` contract.

## References

- `src/generation/model-acquisition/source.ts` — `ModelSource`, `ModelSourceId`,
  registry helpers
- `src/generation/model-acquisition/{hf-source,modelscope-source,huggingbay-source}.ts`
- `src/generation/model-acquisition/{direct-download,huggingbay-download,service}.ts`
- `src/config/model-sources.ts` (phase 3, in-flight)
- `src/inference/routes.ts`, `packages/core/src/config/schema/generation.ts`
- `src/routes/admin/model-download.ts`,
  `src/validation/schemas/model-download.ts`
- `docs/spec/integrations/llm-serving.md` — honkbox token env table