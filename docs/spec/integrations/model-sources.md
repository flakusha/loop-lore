<!-- SPDX-License-Identifier: Apache-2.0 -->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors -->

> High-level notes — may drift from implementation. Authoritative source is `src/` and AGENTS.md.

# Model Acquisition Sources

Selectable weight hosts for server-side ComfyUI model downloads. The default
source is HuggingFace; ModelScope and Hugging Bay are direct alternatives.
OpenFace is a read-only manifest/catalog handoff only. `Civitai` has no client
in loop-lore and is not an adapter.

**Status:** Phases 1–2 (source abstraction, ModelScope, Hugging Bay) and
the manifest-only OpenFace adapter are implemented in
`src/generation/model-acquisition/`. Source enable/disable config + capability
payload (phase 3) shipped on `dev` (`b989833ba`); browser catalog/wllama
mapping (phase 5) shipped on `dev` (`f344fc7cc`, `0501bce99`).

> **Precedence:** `src/` code, `AGENTS.md` and generated schemas win over this
> page. Section status markers below distinguish shipped adapters from
> planned contracts.

## Source abstraction

`src/generation/model-acquisition/source.ts` owns the registry contract; one
adapter per host implements it.

- `ModelSourceId` — `"huggingface" | "modelscope" | "huggingbay" | "openface"`.
- `MODEL_SOURCE_IDS` — registry order constant used for validation and
  advertised source ordering.
- `isModelSourceId(value)` — type guard over `MODEL_SOURCE_IDS`.
- `getModelSource(id)` — returns the adapter for a supported id.

`ModelSource` members:

| Member | Contract |
| --- | --- |
| `id` | `ModelSourceId` |
| `defaultRevision` | revision used when the request omits one |
| `tokenEnv` | env var name holding this source's credential, or `null` when unused |
| `hostLabel` | human label used in error messages |
| `assertRepo(repo)` | normalizes/validates `owner/name` |
| `normalizeRevision(revision)` | validates/defaults branch, tag or commit |
| `resolveUrl(repo, revision, path)` | canonical file URL for redirect-policy downloads |
| `isAllowedHost(host)` | host allowlist predicate for API/CDN hops |
| `isAuthHost(host)` | only host allowed to receive the credential header |
| `list(opts)` | repo listing as `SourceListResult` |
| `openFile?(opts)` | optional source-specific stream opener returning `SourceOpenResult` |

Data types:

- `SourceFileEntry` — `{ path, sizeBytes?, sha256?, infohash? }` (repo-relative
  POSIX path; SHA-256 is lowercase hex when the source reports it; `infohash`
  is the BitTorrent v2 infohash when published, e.g. OpenFace manifests).
- `SourceListOptions` — `{ repo, revision?, token?, fetchImpl?, signal? }`.
- `SourceListResult` — `{ ok: true, files, revision }` (effective revision) or
  `{ ok: false, error, status? }`; listing failures are values, not throws.
- `SourceOpenOptions` — `{ repo, revision, path, token?, fetchImpl?, signal? }`.
- `SourceOpenResult` — `{ response, onVerified? }`; `response` is the live
  stream to copy and `onVerified` runs after local size/SHA-256 verification
  and atomic rename (Hugging Bay completion report).

`downloadSourceFiles` (`direct-download.ts`) takes an optional `source`
(default `huggingface`) and drives `list`/`resolveUrl`/`openFile` with the
host allowlist and credential-scoping policy. OpenFace is rejected early with
`ok: false` before any directory creation, listing or fetch. `service.ts`
carries `source` on request, plan and job view; `planRequest` defaults to
`huggingface` and rejects an unknown id with error code `invalid`.

## Supported sources

| Source | Status | Default revision | Listing / download mechanism | Credential env |
| --- | --- | --- | --- | --- |
| `huggingface` | Shipped (default) | `main` | HF API repo tree listing; `resolve/{revision}/{path}` canonical URL + same-provider CDN redirects | `HF_TOKEN` |
| `modelscope` | Shipped | `master` | `/api/v1/models/{repo}/repo/files` listing (blob rows); download URL `/api/v1/models/{repo}/repo?Revision=&FilePath=` | `MODELSCOPE_TOKEN` |
| `huggingbay` | Shipped | `main` | `/api/v1/resolve` → `/api/v1/artifacts/{id}/download-plan`; requires `serve.downloadReady` and per-file `downloadUrl`; 302 signed URL + completion report | `HUGGINGBAY_API_KEY` (optional) |
| `openface` | Shipped (manifest-only handoff) | `main` | Manifest API `https://openface.co/api/v1/repos/{type}/{org}/{repo}` accepting root/nested `files` arrays; no server HTTP byte transport, no external `openface` CLI invocation | none |

Notes:

- **HuggingFace** — the historical path; honkbox managed downloads are
  preferred for this source when honkbox hosts the repo (provider inferred as
  `hf`, `HF_TOKEN`; revision passed only when it is a 40-hex commit).
- **ModelScope** — accepts the same `owner/name` repo shape; listing maps
  `Path`/`Size`/`Sha256` and rejects unsafe paths. `Authorization: Bearer`
  goes to `modelscope.cn` only. Repo listing has no cursor pagination beyond
  the upstream API cap (`ponytail` marker in `modelscope-source.ts`). Honkbox
  managed downloads are preferred when honkbox hosts the repo (provider
  `model_scope`, `MODELSCOPE_TOKEN`); revision is passed through as-is.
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
  lookup and handoff: plans list file paths/SHA-256, emit the manifest-only and
  handoff notes, and add per-file `sha256`/`infohash` facts. No HTTP byte
  stream is served and no subprocess is spawned; service `start` rejects
  `source: "openface"` with error code `invalid`, and direct
  `downloadSourceFiles` rejects OpenFace before any side effect.

### OpenFace handoff

1. Call `POST /api/v1/admin/model-downloads/plan` with `source: "openface"`
   and a `{type}/{org}/{repo}` id. The plan returns manifest `files[]`
   (`path`, optional `sizeBytes`, `sha256`, `infohash`) and handoff notes.
2. Fetch bytes outside loop-lore using the `openface` CLI or a BitTorrent v2
   client with the manifest/root `infohash`, then place files under the planned
   ComfyUI destination folder (`destinationDir` from the plan).
3. Optional local workaround: `openface serve` can expose an HF-compatible
   endpoint for your own HF-shaped downloader (see the `hfEndpoint`
   limitation below).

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
  - `huggingface`: `huggingface.co`, `hf.co` (or the configured loopback
    `generation.localModels.hfEndpoint` origin only, when set)
  - `modelscope`: `modelscope.cn`, `modelscope.com`
  - `huggingbay`: `huggingbay.xyz` (the 302 signed CDN URL must be `https`
    but is not host-allowlisted by design — it carries a source-signed URL and
    receives no credential)
  - `openface`: `openface.co` (manifest API only; redirects are not followed)
- **Manual redirects** — `safeFetch` runs with `redirect: "manual"`; the
  downloader follows at most a bounded number of hops and re-checks the
  protocol + `isAllowedHost` on every hop, so a resolved URL cannot steer a
  fetch to an arbitrary origin (SSRF host guard). When `hfEndpoint` is
  configured, HF downloads allow only that exact configured origin (same
  scheme/host/port); `http` is permitted only for that loopback origin.
- **Credential scoping** — the bearer token is attached only when the hop
  equals the source's `isAuthHost` (API host); cross-host CDN redirects drop
  the auth header and rely on the signed URL. Credentials never appear in
  URLs or error text.
- **Path safety** — repo paths are validated (`assertHfRepoPath`/repo guard)
  before listing entries are accepted or destination files are resolved under
  the ComfyUI models root; downloads write to a temp file and rename atomically
  after size/SHA-256 verification.

## Config selection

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
  `default = "huggingface"` — backward compatible even though the registry has
  four ids; ModelScope, Hugging Bay and OpenFace are disabled by default.
- Non-HuggingFace sources default off; opt in with `true` or
  `{ enabled: true }`.
- `enabled` follows the four-id `MODEL_SOURCE_IDS` registry order.
- `default` omitted → first enabled source in that registry order (`null` when
  none is enabled).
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


### HuggingFace endpoint proxy (`hfEndpoint`)

`generation.localModels.hfEndpoint` optionally points HuggingFace resolve/list
requests at a local HF-shaped proxy (for example `openface serve` exposing an
HF-compatible endpoint). When set:

- HF resolve URL becomes `${hfEndpoint}/<repo>/resolve/<revision>/<file>`.
- HF tree listing uses the same origin (`${hfEndpoint}/api/models/...`).
- The value is validated as a URL origin with protocol `http:` or `https:` and
  loopback hostname only (`localhost`, `127.0.0.1`, `::1`). Remote hosts are
  rejected (no remote proxy / no SSRF widening).
- Direct-download host/protocol guards allow only that exact configured
  loopback origin for the HF source; default HuggingFace/CDN allowlist behavior
  is unchanged when `hfEndpoint` is unset.
- Default: unset (`https://huggingface.co`).

```yaml
generation:
  localModels:
    hfEndpoint: "http://127.0.0.1:8080" # loopback HF-shaped proxy only
```

### Capability payload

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
  effective default enabled source or `null` when none is enabled (absent
  config advertises `{ "enabled": ["huggingface"], "default": "huggingface" }`).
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
- Plan response: required `source`
  (`huggingface|modelscope|huggingbay|openface`); `revision` is the effective
  revision (`main`/`master`); `backend` stays `"direct" | "honkbox"` (`direct`
  covers all non-honkbox sources).
- Job view (`GET`/list/`DELETE`): carries `source` alongside state, files and
  byte counters.
- **OpenFace handoff:** the plan lists manifest files/SHA-256 and emits the
  manifest-only/handoff notes plus per-file `sha256`/`infohash`; there is no
  byte-download job (no HTTP stream, no external CLI). Service `start` rejects
  `source: "openface"` with error code `invalid` (HTTP 400); direct
  `downloadSourceFiles` rejects OpenFace with `ok: false`, `cancelled: false`,
  empty `files`/`totalBytes: 0`, and no destination directory or fetch.

Honkbox managed downloads are preferred for HuggingFace and ModelScope when honkbox hosts the repo (ModelScope uses provider `model_scope` + `MODELSCOPE_TOKEN`, revision passed through; HF keeps 40-hex commit pinning). Hugging Bay/OpenFace stay on direct/manifest-only paths.

## Browser catalog / wllama source mapping

Browser-local downloads map onto the same source selection contract:

- **Manifest catalog** (`src/inference/manifest.ts`): `LocalModelFile` carries
  optional `source` (default `huggingface`) and
  `alternateUrls?: Record<string, string>` keyed by source id (ModelScope
  resolve / Hugging Bay hosted files where available); `LocalModelDescriptor`
  carries optional `source` and GGUF `{ repo, file, source?, alternateUrls?,
  url? }`. Selection rewrites file/GGUF URLs to the chosen source only when
  every browser-facing URL supports it; the default HuggingFace output is
  byte-equivalent to before.
- **wllama worker** (`src/frontend/alpine/wllama-engine.worker.ts`):
  `resolveDirectUrl` prefers the injected `modelSource.url`, then the selected
  source `alternateUrls` entry, then `sourceBase` (default
  `https://huggingface.co`) `${base}/${repo}/resolve/main/${file}`.
- **Capability parsing** (`src/frontend/alpine/model-catalog.ts`):
  `fetchCapability` reads canonical `modelSources: { enabled, default }` plus
  the flat `enabledSources`/`defaultSource` aliases (tolerant of an id array or
  id→boolean map; absent means legacy HuggingFace behavior and capability
  failures fail open).
- **Catalog gating** (`model-catalog.ts` / `model-manager.ts`):
  `filterCatalogBySources` keeps entries whose files are hosted by an enabled
  source (`BROWSER_SOURCE_HOSTS`), rewrites URLs to an enabled alternate, and
  never silently falls back to HuggingFace when it is disabled; OpenFace and
  metadata-only Hugging Bay entries have no browser bytes and are dropped. The
  manager shows the existing unavailable state (no HTML injection, no silent
  fallback) and re-checks gating at download time.

## Known limitations

- **HF metadata reads unchanged** — news/boards/leaderboards/weight-confirm
  feeds (`src/models/news.ts`, `boards-*.ts`, `weight-confirm.ts`) still target
  HuggingFace endpoints; disabling HuggingFace server downloads does not
  rewrite those reads.
- **No OpenFace byte transport** — no BitTorrent dependency, no external
  `openface` CLI subprocess; only manifest/catalog handoff. Service `start` and
  direct `downloadSourceFiles` both reject OpenFace.
- **No `hfEndpoint` proxy knob** — loop-lore does not expose a configurable HF
  endpoint for `openface serve`-style proxying; adding one would require
  threading a configurable host through the HF source contract and a matching
  SSRF host-allowlist policy change (security-sensitive). Use the external
  handoff/manual download instead.
- **Hugging Bay resume** — the signed URL is refreshed once before streaming
  on 403/expiry; there is no mid-stream reopen/Range resume.
- **No UI source selector** — acquisition is admin API/docs-only; no frontend
  component calls `/admin/model-downloads` yet.
- **Browser downloads default to HuggingFace** — browser bytes are offered only
  for sources with manifest `alternateUrls`/source gating that the capability
  advertises; unmapped sources, OpenFace (no browser hosts) and metadata-only
  Hugging Bay entries stay unavailable instead of falling back to HF.
- **ModelScope listing cap** — no pagination beyond the upstream repo-files
  API limit.
- **Civitai** — no client or adapter exists; only a future adapter behind the
  same `ModelSource` contract.

## References

- `src/generation/model-acquisition/source.ts` — `ModelSource`, `ModelSourceId`,
  registry helpers
- `src/generation/model-acquisition/{hf-source,modelscope-source,huggingbay-source,openface-source}.ts`
- `src/generation/model-acquisition/{direct-download,huggingbay-download,service}.ts`
- `src/config/model-sources.ts`
- `src/inference/manifest.ts`,
  `src/frontend/alpine/{wllama-engine.worker,model-catalog,model-manager}.ts`
- `src/inference/routes.ts`, `packages/core/src/config/schema/generation.ts`
- `src/routes/admin/model-download.ts`,
  `src/validation/schemas/model-download.ts`
- `docs/spec/integrations/llm-serving.md` — honkbox token env table
