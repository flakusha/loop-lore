// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 255
// Cohesive admin schema barrel: one bounded schema per admin route; the
// remote-model fields share the honkbox download contract.

/**
 * Admin route validation schemas.
 */

import { t, } from "elysia";
import { ADMIN_NAME_PATTERN, } from "./name-pattern";
import { OptionalId, } from "./primitives";

export { ADMIN_NAME_PATTERN, };

// ── Admin routes ───────────────────────────────────────────

export const ADMIN_ROLES = ["admin", "user", "viewer",] as const;


export const AdminRoleUpdateBody = t.Object({
  // Plain string + runtime check in the route: Elysia 1.4 compiles t.UnionEnum
  // with "default": <first member>, so an ABSENT role would be silently
  // replaced by "admin" instead of failing validation.
  role: t.String({ maxLength: 32, },),
},);
export const AdminSystemConfigBody = t.Object({
  // key caps at the shared entity-name length; value matches the 1 MiB import
  // envelope (AdminSystemConfigImportBody) for the same config payload domain.
  key: t.String({ minLength: 1, maxLength: 255, },),
  value: t.String({ maxLength: 1024 * 1024, },),
  description: t.Optional(t.String({ maxLength: 1000, },),),
},);
/**
 * Body for POST /api/admin/system-config/import — accept a YAML/TOML payload
 * produced by the matching export endpoint. `format` selects the parser;
 * `content` is the raw file text (≤1MB enforced in the route).
 */
export const AdminSystemConfigImportBody = t.Object({
  format: t.Union([t.Literal("yaml"), t.Literal("toml")],),
  content: t.String({ maxLength: 1024 * 1024, },),
});

/**
 * Body for POST /api/v1/admin/setup/providers — an operator-entered provider
 * instance. `apiKey` is optional: omitting it on an update keeps the stored
 * (sealed) key, an empty string clears it. `allowedHosts` is the operator's
 * explicit host approval; when omitted the base URL's own host is approved. Its
 * entries are bare hostnames — no scheme, path, port or userinfo.
 */
/**
 * Provider kinds the first-run wizard can materialize. Optional on the wire —
 * absent means openai-compatible, the only kind the wizard wrote before.
 * An unknown kind fails validation (400); it never silently defaults.
 */
export const ServerProviderKindSchema = t.Union(
  [t.Literal("openai-compatible"), t.Literal("anthropic"), t.Literal("ollama-native"),],
);

/** Per-model $/1M components (USD per 1M tokens); each optional, non-negative. */
export const PricingPer1MBody = t.Object({
  input: t.Optional(t.Number({ minimum: 0, },),),
  output: t.Optional(t.Number({ minimum: 0, },),),
  cacheWrite: t.Optional(t.Number({ minimum: 0, },),),
  cacheRead: t.Optional(t.Number({ minimum: 0, },),),
},);

export const AdminSetupProviderBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 64, pattern: ADMIN_NAME_PATTERN, },),
  label: t.String({ minLength: 1, maxLength: 200, },),
  baseUrl: t.String({ minLength: 1, maxLength: 2048, },),
  model: t.String({ minLength: 1, maxLength: 200, },),
  kind: t.Optional(ServerProviderKindSchema,),
  apiKey: t.Optional(t.String({ maxLength: 4096, },),),
  allowedHosts: t.Optional(t.Array(t.String({ minLength: 1, maxLength: 253, },),),),
  setDefault: t.Optional(t.Boolean(),),
  allowUserApiKey: t.Optional(t.Boolean(),),
  pricingPer1M: t.Optional(PricingPer1MBody,),
},);

/** A stored provider instance — never carries key material. */
export const AdminServerProviderDescriptor = t.Object({
  name: t.String(),
  label: t.String(),
  baseUrl: t.String(),
  model: t.String(),
  kind: t.Optional(ServerProviderKindSchema,),
  allowedHosts: t.Array(t.String()),
  hasApiKey: t.Boolean(),
  /** Whether the stored instance accepts user BYO API keys. */
  allowUserApiKey: t.Optional(t.Boolean(),),
  pricingPer1M: t.Optional(PricingPer1MBody,),
  /** Whether the instance is live in the provider registry. */
  state: t.Union([t.Literal("live"), t.Literal("error"),],),
  /** Why the instance is not live — present only in the error state. */
  error: t.Optional(t.String()),
},);

/** Response body of GET /api/v1/admin/setup/providers. */
export const AdminSetupProvidersResponse = t.Object({
  providers: t.Array(AdminServerProviderDescriptor,),
  meta: t.Optional(t.Any(),),
},);

/** Response body of POST /api/v1/admin/setup/providers. */
export const AdminSetupProviderResponse = t.Object({
  ok: t.Boolean(),
  provider: AdminServerProviderDescriptor,
  meta: t.Optional(t.Any(),),
},);

// ── sd.cpp discovery / setup (admin sd-status surface) ────────

/**
 * Body for POST /api/admin/sd-status/sdcpp/setup — an operator-entered sd.cpp
 * instance. `apiKey` is optional: omitting it on an update keeps the stored
 * (sealed) key, an empty string clears it. `defaults` fields fall back to the
 * sd.cpp generation defaults when omitted.
 */
export const AdminSdCppSetupBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 64, pattern: ADMIN_NAME_PATTERN, },),
  label: t.Optional(t.String({ minLength: 1, maxLength: 200, },),),
  baseUrl: t.String({ minLength: 1, maxLength: 2048, },),
  purpose: t.Optional(t.Union([t.Literal("generate"), t.Literal("edit"), t.Literal("both")],),),
  defaults: t.Optional(t.Object({
    width: t.Optional(t.Number(),),
    height: t.Optional(t.Number(),),
    steps: t.Optional(t.Number(),),
    cfgScale: t.Optional(t.Number(),),
    sampler: t.Optional(t.String({ minLength: 1, maxLength: 100, },),),
    negativePrompt: t.Optional(t.String({ maxLength: 4000, },),),
  },),),
  apiKey: t.Optional(t.String({ maxLength: 4096, },),),
},);

/** A stored sd.cpp setup descriptor — never carries key material. */
export const AdminSdCppSetupDescriptor = t.Object({
  name: t.String(),
  label: t.String(),
  baseUrl: t.String(),
  purpose: t.Union([t.Literal("generate"), t.Literal("edit"), t.Literal("both")],),
  defaults: t.Object({
    width: t.Number(),
    height: t.Number(),
    steps: t.Number(),
    cfgScale: t.Number(),
    sampler: t.String(),
    negativePrompt: t.Optional(t.String(),),
  },),
  hasApiKey: t.Boolean(),
},);

/** Response body of POST /api/admin/sd-status/sdcpp/setup. */
export const AdminSdCppSetupResponse = t.Object({
  ok: t.Boolean(),
  provider: AdminSdCppSetupDescriptor,
  /** True — the saved instance joins the generation failover candidates
   * immediately; consumers that read only config-file providers (image-edit,
   * emotion avatars) do not consult stored setups yet. */
  generationLive: t.Boolean(),
},);

/** One probed sd.cpp instance in the discovery response. */
export const AdminSdCppDiscoveryEntry = t.Object({
  name: t.String(),
  baseUrl: t.String(),
  /** Where the candidate came from: config file, stored setup, or the
   * auto-spawned sd.cpp instance. */
  source: t.Union([t.Literal("config"), t.Literal("stored"), t.Literal("auto-start")],),
  /** Whether the generation failover path dispatches to this instance. */
  dispatching: t.Boolean(),
  reachable: t.Boolean(),
  latencyMs: t.Optional(t.Number(),),
  version: t.Optional(t.String(),),
  /** Loaded-model state from the native runtime status. */
  state: t.Optional(t.String(),),
  models: t.Optional(t.Array(t.String(),),),
  /** Cached llmfit verdicts for probed models (present only on a hit). */
  modelFits: t.Optional(t.Array(t.Object({
    id: t.String(),
    fitLevel: t.Union([t.String(), t.Null()],),
    bestQuant: t.Union([t.String(), t.Null()],),
  },),),),
  serverError: t.Optional(t.String(),),
  /** Structured skip reason when unreachable. */
  reason: t.Optional(t.String(),),
  detail: t.Optional(t.String(),),
  httpStatus: t.Optional(t.Number(),),
},);

/** Response body of GET /api/admin/sd-status/sdcpp. */
export const AdminSdCppDiscoveryResponse = t.Object({
  probedAt: t.String(),
  providers: t.Array(AdminSdCppDiscoveryEntry,),
},);

// ── ComfyUI discovery / setup (admin sd-status surface) ───────

/**
 * Body for POST /api/admin/sd-status/comfyui/setup — an operator-entered
 * ComfyUI instance. `apiKey` is optional (Bearer credential for
 * reverse-proxy-fronted engines): omitting it on an update keeps the stored
 * (sealed) key, an empty string clears it. `workflow` pins a workflow name
 * (filename without extension); `defaults` fields fall back to the ComfyUI
 * generation defaults when omitted.
 */
export const AdminComfyUISetupBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 64, pattern: ADMIN_NAME_PATTERN, },),
  label: t.Optional(t.String({ minLength: 1, maxLength: 200, },),),
  baseUrl: t.String({ minLength: 1, maxLength: 2048, },),
  purpose: t.Optional(t.Union([t.Literal("generate"), t.Literal("edit"), t.Literal("both")],),),
  workflow: t.Optional(t.String({ minLength: 1, maxLength: 200, pattern: "^[A-Za-z0-9._-]+$", },),),
  defaults: t.Optional(t.Object({
    width: t.Optional(t.Number(),),
    height: t.Optional(t.Number(),),
    steps: t.Optional(t.Number(),),
    cfgScale: t.Optional(t.Number(),),
    sampler: t.Optional(t.String({ minLength: 1, maxLength: 100, },),),
    negativePrompt: t.Optional(t.String({ maxLength: 4000, },),),
  },),),
  apiKey: t.Optional(t.String({ maxLength: 4096, },),),
},);

/** A stored ComfyUI setup descriptor — never carries key material. */
export const AdminComfyUISetupDescriptor = t.Object({
  name: t.String(),
  label: t.String(),
  baseUrl: t.String(),
  purpose: t.Union([t.Literal("generate"), t.Literal("edit"), t.Literal("both")],),
  workflow: t.Optional(t.String(),),
  defaults: t.Object({
    width: t.Number(),
    height: t.Number(),
    steps: t.Number(),
    cfgScale: t.Number(),
    sampler: t.String(),
    negativePrompt: t.Optional(t.String(),),
  },),
  hasApiKey: t.Boolean(),
},);

/** Response body of POST /api/admin/sd-status/comfyui/setup. */
export const AdminComfyUISetupResponse = t.Object({
  ok: t.Boolean(),
  provider: AdminComfyUISetupDescriptor,
  /** True — the saved instance joins the generation failover candidates
   * immediately; consumers that read only config-file providers (image-edit,
   * emotion avatars) do not consult stored setups. */
  generationLive: t.Boolean(),
},);

/** One probed ComfyUI instance in the discovery response. */
export const AdminComfyUIDiscoveryEntry = t.Object({
  name: t.String(),
  baseUrl: t.String(),
  /** Where the candidate came from: config file, stored setup, or the auto-started standalone instance. */
  source: t.Union([t.Literal("config"), t.Literal("stored"), t.Literal("auto-start")],),
  /** Whether the generation failover path dispatches to this instance. */
  dispatching: t.Boolean(),
  reachable: t.Boolean(),
  latencyMs: t.Optional(t.Number(),),
  version: t.Optional(t.String(),),
  pythonVersion: t.Optional(t.String(),),
  pytorchVersion: t.Optional(t.String(),),
  /** Advertised compute devices (name/type pairs). */
  devices: t.Optional(t.Array(t.Object({
    name: t.Optional(t.String(),),
    type: t.Optional(t.String(),),
  },),),),
  /** Structured skip reason when unreachable. */
  reason: t.Optional(t.String(),),
  detail: t.Optional(t.String(),),
  httpStatus: t.Optional(t.Number(),),
  /** Lifecycle state of the auto-started standalone instance (source="auto-start" only). */
  autoStartState: t.Optional(t.Union([
    t.Literal("starting"),
    t.Literal("ready"),
    t.Literal("failed"),
    t.Literal("stopped"),
  ],),),
  /** Why the auto-start launch failed (source="auto-start" only). */
  autoStartReason: t.Optional(t.String(),),
},);

/** Response body of GET /api/admin/sd-status/comfyui. */
export const AdminComfyUIDiscoveryResponse = t.Object({
  probedAt: t.String(),
  providers: t.Array(AdminComfyUIDiscoveryEntry,),
},);

// ── Backup / llama-swap / setup-name boundaries ──────────

/** Restore body: a bounded snapshot name plus an explicit destructive ack. */
export const AdminDbBackupRestoreBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 64, pattern: ADMIN_NAME_PATTERN, }),
  confirmation: t.Literal("RESTORE"),
},);

export const AdminLlamaSwapConfigBody = t.Object({
  autoStartEnabled: t.Optional(t.Boolean(),),
  listenPort: t.Optional(t.Integer({ minimum: 1, maximum: 65_535, },),),
  configPath: t.Optional(t.String({ minLength: 1, maxLength: 4096, pattern: "\\S", },),),
},);

export const AdminLlamaSwapStatusResponse = t.Object({
  configured: t.Boolean(),
  autoStartEnabled: t.Boolean(),
  listenPort: t.Union([t.Integer(), t.Null()],),
  configPath: t.Union([t.String(), t.Null()],),
  running: t.Boolean(),
  /** Warm model ids with cached llmfit verdicts (fit fields null on a miss). */
  models: t.Optional(t.Array(t.Object({
    id: t.String(),
    fitLevel: t.Union([t.String(), t.Null()],),
    bestQuant: t.Union([t.String(), t.Null()],),
  },),),),
},);

/** Path parameter for both sd.cpp and ComfyUI setup deletes. */
export const AdminSdSetupNameParams = t.Object({
  name: t.String({ minLength: 1, maxLength: 64, pattern: ADMIN_NAME_PATTERN, }),
},);

export const AdminModelRoleOverrideBody = t.Object({
  provider: t.String({ minLength: 1, maxLength: 128, },),
  model: t.String({ minLength: 1, maxLength: 256, },),
  temperature: t.Optional(t.Union([t.Number(), t.Null()],),),
  maxTokens: t.Optional(t.Union([t.Number(), t.Null()],),),
},);

export const AdminChatUpdateBody = t.Object({
  status: t.Optional(t.String({ maxLength: 32, },),),
  is_pinned: t.Optional(t.Union([t.Literal("pinned"), t.Literal("unpinned"), t.Literal("archived"),],),),
  world_id: OptionalId,
},);

// ── Honkbox model-catalog search + managed downloads (admin proxy) ──

/** Query for GET /api/v1/admin/honkbox/model-catalog/search. */
export const AdminHonkboxCatalogSearchQuery = t.Object({
  q: t.String({ minLength: 1, maxLength: 256, }),
  source: t.Optional(t.String({ minLength: 1, maxLength: 32, }),),
  limit: t.Optional(t.Integer({ minimum: 1, maximum: 50, }),),
},);

/**
 * Body for POST /api/v1/admin/honkbox/downloads (honkbox `DownloadRequest`
 * subset). Exactly one source form is enforced in the route: `repo`+`file`
 * or `url`. `tokenEnv` is the NAME of a honkbox env var only — there is
 * deliberately no raw-token field on this surface. The conventional names
 * (HF_TOKEN, CIVITAI_TOKEN, GITHUB_TOKEN, MODELSCOPE_TOKEN, ZENODO_TOKEN) are
 * listed as `HONKBOX_DOWNLOAD_TOKEN_ENVS` in
 * `src/integrations/honkbox/downloads.ts`; their values live in honkbox's env
 * file or process env (`generation.autoStart.honkbox.envFile`).
 */
export const AdminHonkboxDownloadCreateBody = t.Object({
  repo: t.Optional(t.String({ minLength: 1, maxLength: 512, }),),
  file: t.Optional(t.String({ minLength: 1, maxLength: 1024, }),),
  url: t.Optional(t.String({ minLength: 1, maxLength: 4096, }),),
  path: t.Optional(t.String({ minLength: 1, maxLength: 1024, }),),
  kind: t.Union([
    t.Literal("llm",),
    t.Literal("sd",),
    t.Literal("stt",),
    t.Literal("tts",),
    t.Literal("ocr",),
    t.Literal("upscaler",),
    t.Literal("asset",),
  ],),
  // The provider roster is server-advertised and grows dynamically; the
  // download client gates it on the probed capabilities. Keep the request
  // boundary bounded without freezing the roster in this schema.
  provider: t.Optional(t.String({ minLength: 1, maxLength: 64, }),),
  revision: t.Optional(t.String({ minLength: 1, maxLength: 128, }),),
  expectedSha256: t.Optional(t.String({ pattern: "^[0-9a-f]{64}$", }),),
  dryRun: t.Optional(t.Boolean(),),
  resume: t.Optional(t.Boolean(),),
  tokenEnv: t.Optional(t.String({ pattern: "^[A-Z_][A-Z0-9_]*$", maxLength: 128, }),),
  allowPatterns: t.Optional(t.Array(t.String({ minLength: 1, maxLength: 1024, },),),),
  ignorePatterns: t.Optional(t.Array(t.String({ minLength: 1, maxLength: 1024, },),),),
  destinationRoot: t.Optional(t.String({ minLength: 1, maxLength: 1024, }),),
},);

/**
 * Body for POST /api/v1/admin/honkbox/catalog/provenance/refresh (honkbox
 * `ProvenanceRefreshRequest` subset). `slugs` selects registry entries;
 * omitted means every catalog entry.
 */
export const AdminHonkboxProvenanceRefreshBody = t.Object({
  slugs: t.Optional(t.Array(t.String({ minLength: 1, maxLength: 512, },),),),
  missingOnly: t.Optional(t.Boolean(),),
},);
