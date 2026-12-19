// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 575
// Measured 575 code lines (2026-12-19): the admin projection owns the status
// models, normalizers and bridge callers (status, models/fit/downloads,
// catalog search/detail, dry-run plan, verify) in one module.

/**
 * Read-only admin caller for the honkbox capability/queue status panel.
 *
 *   GET /api/v1/admin/honkbox/status
 *
 * The server owns the probe and fails closed to an explicit `unavailable`
 * state; this module only projects the contracted fields. An error stays in
 * the section's own channel so the rest of the Local Models tab remains usable.
 */
import { safeResponseJson, } from "../../utils";
import { jsonParseOr, safeJsonStringify, } from "./json";

/** `GET /api/v1/admin/honkbox/status`. */
export const HONKBOX_STATUS_URL = "/api/v1/admin/honkbox/status";

/** `GET /api/v1/admin/honkbox/models` (L1 bridge read). */
export const HONKBOX_MODELS_URL = "/api/v1/admin/honkbox/models";

/** `GET /api/v1/admin/honkbox/fit` (L1 bridge read). */
export const HONKBOX_FIT_URL = "/api/v1/admin/honkbox/fit";

/** `GET /api/v1/admin/honkbox/downloads` (L1 bridge read). */
export const HONKBOX_DOWNLOADS_URL = "/api/v1/admin/honkbox/downloads";

/** `GET /api/v1/admin/honkbox/model-catalog/search` (remote catalog proxy). */
export const HONKBOX_CATALOG_SEARCH_URL = "/api/v1/admin/honkbox/model-catalog/search";

/** `GET /api/v1/admin/honkbox/model-catalog/<source>/<modelId>` (catalog detail proxy). */
export const HONKBOX_CATALOG_DETAIL_URL = "/api/v1/admin/honkbox/model-catalog";

/** `POST /api/v1/admin/honkbox/downloads/verify` (verify proxy). */
export const HONKBOX_DOWNLOAD_VERIFY_URL = "/api/v1/admin/honkbox/downloads/verify";

/** One writable output container the server advertises. */
export interface HonkboxWriteFormat {
  format: string;
  compression: boolean;
}

/** Output-compression bounds plus the request-body ceiling. */
export interface HonkboxOutputCompression {
  min: number;
  max: number;
  appliesTo: string;
  bodyBytes: number;
}

/** One per-kind admission queue row. */
export interface HonkboxQueueKind {
  kind: string;
  queueCap: number;
  ttlSecs: number;
}

/** Recognizer surface; null when the server advertised no recognizers. */
export interface HonkboxRecognition {
  barcode: boolean;
  ocr: boolean;
}

/** Capability surface as served by the admin route. */
export interface HonkboxCapabilities {
  features: Record<string, boolean>;
  writeFormats: HonkboxWriteFormat[];
  outputCompression: HonkboxOutputCompression;
  queueKinds: HonkboxQueueKind[];
  recognition: HonkboxRecognition | null;
}

/** Honkbox status as served by the admin route. */
export interface HonkboxStatus {
  configured: boolean;
  state: "unavailable" | "degraded" | "available";
  availability: boolean;
  reason: string | null;
  gpuSlots: number | null;
  queueWaitSecs: number | null;
  retryAfterSecs: number | null;
  jobsEnabled: boolean;
  eventsEnabled: boolean;
  toolsEnabled: boolean;
  scopesEnabled: boolean;
  scopeConsumers: string[];
  externalTools: { id: string; available: boolean }[];
  cached: boolean;
  capabilities: HonkboxCapabilities;
  live: HonkboxLiveView;
}

/** One live-queue job row (ids/models are registry slugs, never paths). */
export interface HonkboxLiveJob {
  id: string | null;
  kind: string;
  model: string | null;
  state: string;
  position: number;
  ttlSecs: number;
}

/** Live `/v1/queue` section as served by the admin route. */
export interface HonkboxLiveQueue {
  live: boolean;
  reason: string | null;
  gpuSlots: number | null;
  queued: number | null;
  queueWaitSecs: number | null;
  jobs: HonkboxLiveJob[];
  perKind: { kind: string; queueDepth: number; running: number }[];
}

/** Live `/v1/status/warnings` section. */
export interface HonkboxLiveWarnings {
  live: boolean;
  reason: string | null;
  warnings: { code: string; source: string; message: string }[];
}

/** Live `/v1/memory` section (resident slugs and budget flags only). */
export interface HonkboxLiveMemory {
  live: boolean;
  reason: string | null;
  residentSlugs: string[];
  gpuSlotBusy: boolean | null;
  prefixCount: number;
}

/** Live reads bridged into the status view. */
export interface HonkboxLiveView {
  queue: HonkboxLiveQueue;
  warnings: HonkboxLiveWarnings;
  memory: HonkboxLiveMemory;
}

/** Alpine component state for the honkbox panel. */
export interface AdminHonkboxState {
  status: HonkboxStatus;
  loading: boolean;
  error: string;
  /** Model-lifecycle read state; unavailable is distinct from error/empty. */
  modelState: "idle" | "loading" | "ok" | "unavailable" | "error";
  modelsLoading: boolean;
  modelsError: string;
  models: HonkboxModelSummary[];
  fitRows: HonkboxFitRow[];
  downloads: HonkboxDownloadRow[];
  catalogQuery: string;
  catalogSource: string;
  catalogLoading: boolean;
  catalogError: string;
  catalogResults: HonkboxCatalogResult[];
  catalogDetail: HonkboxCatalogDetail | null;
  planKind: string;
  planRepo: string;
  planFile: string;
  planLoading: boolean;
  planError: string;
  plan: HonkboxDownloadPlan | null;
  verifyKind: string;
  verifyPath: string;
  verifyLoading: boolean;
  verifyError: string;
  verifyResult: HonkboxVerifyResult | null;
  /** Alpine lifecycle hook — loads the current status. */
  init(): Promise<void>;
  /** Reload the status from the server. */
  loadStatus(): Promise<void>;
  /** Load the read-only model-lifecycle reads (models/fit/downloads). */
  loadModels(): Promise<void>;
  /** Search the remote honkbox catalog. */
  searchCatalog(): Promise<void>;
  /** Load one remote catalog model detail. */
  loadCatalogDetail(source: string, modelId: string,): Promise<void>;
  /** Request a dry-run plan for one managed download. */
  submitPlan(): Promise<void>;
  /** Verify one managed download file (re-hash). */
  verifyDownload(): Promise<void>;
}

/** One per-model fit row; byte budgets are null when honkbox asserted none. */
export interface HonkboxFitRow {
  slug: string;
  fitLevel: string | null;
  runMode: string | null;
  requiredBytes: number | null;
  availableBytes: number | null;
}

/** One managed-download row. */
export interface HonkboxDownloadRow {
  id: string;
  state: string;
  kind: string;
}

/** One remote catalog search hit. */
export interface HonkboxCatalogResult {
  source: string;
  modelId: string;
  fileCount: number;
}

/** One remote catalog model detail. */
export interface HonkboxCatalogDetail {
  modelId: string;
  files: { path: string; sha256: string | null }[];
}

/** Dry-run plan for one managed download. */
export interface HonkboxDownloadPlan {
  provider: string;
  files: { path: string; bytes: number | null }[];
  notes: string[];
}

/** Verify verdict for one managed file. */
export interface HonkboxVerifyResult {
  state: string;
  sha256: string | null;
  bytes: number | null;
}

/** @param value - unknown JSON value
 * @returns an object view, or an empty record
 */
function asRecord(value: unknown,): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

/** @param value - unknown JSON value
 * @returns a finite number, or 0
 */
function asNumber(value: unknown,): number {
  return typeof value === "number" && Number.isFinite(value,) ? value : 0;
}

/** @param value - unknown JSON value
 * @returns a boolean (absent or non-boolean is false)
 */
function asBool(value: unknown,): boolean {
  return value === true;
}

/**
 * Project the capability surface; anything unknown or malformed reads as absent.
 * @param value - the raw `capabilities` member of the response body
 * @returns the projected capabilities
 */
function normalizeCapabilities(value: unknown,): HonkboxCapabilities {
  const source = asRecord(value,);
  const rawFeatures = asRecord(source.features,);
  const features: Record<string, boolean> = {};
  for (const [key, flag,] of Object.entries(rawFeatures,)) {
    features[key] = asBool(flag,);
  }

  const compression = asRecord(source.outputCompression,);
  const writeFormats = Array.isArray(source.writeFormats,) ? source.writeFormats : [];
  const queueKinds = Array.isArray(source.queueKinds,) ? source.queueKinds : [];
  const recognition = typeof source.recognition === "object" && source.recognition !== null
    ? asRecord(source.recognition,)
    : null;

  return {
    features,
    writeFormats: writeFormats
      .map((row,) => asRecord(row,))
      .filter((row,) => typeof row.format === "string")
      .map((row,) => ({ format: row.format as string, compression: asBool(row.compression,), })),
    outputCompression: {
      min: asNumber(compression.min,),
      max: asNumber(compression.max,),
      appliesTo: typeof compression.appliesTo === "string" ? compression.appliesTo : "",
      bodyBytes: asNumber(compression.bodyBytes,),
    },
    queueKinds: queueKinds
      .map((row,) => asRecord(row,))
      .filter((row,) => typeof row.kind === "string")
      .map((row,) => ({
        kind: row.kind as string,
        queueCap: asNumber(row.queueCap,),
        ttlSecs: asNumber(row.ttlSecs,),
      })),
    recognition: recognition === null
      ? null
      : { barcode: asBool(recognition.barcode,), ocr: asBool(recognition.ocr,), },
  };
}

/** @param value - unknown JSON value
 * @returns the finite number, or null (unknown is never coerced to 0) */
function asNullableNumber(value: unknown,): number | null {
  return typeof value === "number" && Number.isFinite(value,) ? value : null;
}

/** @param value - unknown JSON value
 * @returns the string, or null when absent/blank */
function asNullableString(value: unknown,): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Project the live queue/warnings/memory sections; malformed reads as absent.
 * @param value - the raw `live` member of the response body
 * @returns the projected live view
 */
function normalizeLive(value: unknown,): HonkboxLiveView {
  const source = asRecord(value,);
  const queue = asRecord(source.queue,);
  const warnings = asRecord(source.warnings,);
  const memory = asRecord(source.memory,);
  const jobs = Array.isArray(queue.jobs,) ? queue.jobs : [];
  const perKind = Array.isArray(queue.perKind,) ? queue.perKind : [];
  const warningRows = Array.isArray(warnings.warnings,) ? warnings.warnings : [];
  return {
    queue: {
      live: queue.live === true,
      reason: asNullableString(queue.reason,),
      gpuSlots: asNullableNumber(queue.gpuSlots,),
      queued: asNullableNumber(queue.queued,),
      queueWaitSecs: asNullableNumber(queue.queueWaitSecs,),
      jobs: jobs.map((row,) => asRecord(row,)).filter((row,) => typeof row.kind === "string").map((row,) => ({
        id: asNullableString(row.id,),
        kind: row.kind as string,
        model: asNullableString(row.model,),
        state: asNullableString(row.state,) ?? "",
        position: asNumber(row.position,),
        ttlSecs: asNumber(row.ttlSecs,),
      })),
      perKind: perKind.map((row,) => asRecord(row,)).filter((row,) => typeof row.kind === "string").map((row,) => ({
        kind: row.kind as string,
        queueDepth: asNumber(row.queueDepth,),
        running: asNumber(row.running,),
      })),
    },
    warnings: {
      live: warnings.live === true,
      reason: asNullableString(warnings.reason,),
      warnings: warningRows.map((row,) => asRecord(row,)).filter((row,) => typeof row.message === "string").map((
        row,
      ) => ({
        code: asNullableString(row.code,) ?? "config",
        source: asNullableString(row.source,) ?? "config",
        message: row.message as string,
      })),
    },
    memory: {
      live: memory.live === true,
      reason: asNullableString(memory.reason,),
      residentSlugs: Array.isArray(memory.residentSlugs,)
        ? memory.residentSlugs.filter((slug,): slug is string => typeof slug === "string")
        : [],
      gpuSlotBusy: typeof memory.gpuSlotBusy === "boolean" ? memory.gpuSlotBusy : null,
      prefixCount: asNumber(memory.prefixCount,),
    },
  };
}

/** Fail-closed empty live view. */
function emptyLive(): HonkboxLiveView {
  return normalizeLive(undefined,);
}

/** Fail-closed default: an unprobed honkbox is unavailable, not healthy. */
function unavailableStatus(): HonkboxStatus {
  return {
    configured: false,
    state: "unavailable",
    availability: false,
    reason: "not-loaded",
    gpuSlots: null,
    queueWaitSecs: null,
    retryAfterSecs: null,
    jobsEnabled: false,
    eventsEnabled: false,
    toolsEnabled: false,
    scopesEnabled: false,
    scopeConsumers: [],
    externalTools: [],
    cached: false,
    // Fail-closed: an unprobed honkbox advertises nothing.
    capabilities: {
      features: {},
      writeFormats: [],
      outputCompression: { min: 0, max: 0, appliesTo: "", bodyBytes: 0, },
      queueKinds: [],
      recognition: null,
    },
    live: emptyLive(),
  };
}

/**
 * Keep only contracted fields; anything unknown or malformed reads as absent.
 * @param body - parsed response body
 * @returns the projected status
 */
function normalizeStatus(body: Partial<HonkboxStatus>,): HonkboxStatus {
  const state = body.state;
  const tools = Array.isArray(body.externalTools,) ? body.externalTools : [];
  return {
    configured: body.configured === true,
    state: state === "available" || state === "degraded" || state === "unavailable"
      ? state
      : "unavailable",
    availability: body.availability === true,
    reason: typeof body.reason === "string" ? body.reason : null,
    gpuSlots: typeof body.gpuSlots === "number" ? body.gpuSlots : null,
    queueWaitSecs: typeof body.queueWaitSecs === "number" ? body.queueWaitSecs : null,
    retryAfterSecs: typeof body.retryAfterSecs === "number" ? body.retryAfterSecs : null,
    jobsEnabled: body.jobsEnabled === true,
    eventsEnabled: body.eventsEnabled === true,
    toolsEnabled: body.toolsEnabled === true,
    scopesEnabled: body.scopesEnabled === true,
    scopeConsumers: Array.isArray(body.scopeConsumers,)
      ? body.scopeConsumers.filter((name,): name is string => typeof name === "string")
      : [],
    externalTools: tools.filter((tool,) => typeof tool?.id === "string").map((tool,) => ({
      id: tool.id,
      available: tool.available === true,
    })),
    cached: body.cached === true,
    capabilities: normalizeCapabilities(body.capabilities,),
    live: normalizeLive(body.live,),
  };
}

/** One installed-model row as projected for the panel. */
export interface HonkboxModelSummary {
  id: string;
  slug: string;
  kind: string;
}

/** Rows of a bridge payload: a bare array or a known list member. */
function rowsFrom(data: unknown,): Record<string, unknown>[] {
  const record = asRecord(data,);
  const list = Array.isArray(data,)
    ? data
    : [record.data, record.downloads, record.models, record.items,].find((entry,) => Array.isArray(entry,));

  return Array.isArray(list,) ? list.map((row,) => asRecord(row,)) : [];
}

/**
 * Project per-model fit rows keyed by slug; byte budgets stay null when
 * honkbox asserted none (never coerced to 0). A model missing here reads
 * as unknown fit in the panel, not as a zero score.
 * @param data - the fit bridge payload (`{models: [...]}` upstream)
 * @returns the projected fit rows
 */
function normalizeFitRows(data: unknown,): HonkboxFitRow[] {
  return rowsFrom(data,)
    .filter((row,) => typeof row.slug === "string")
    .map((row,) => ({
      slug: row.slug as string,
      fitLevel: asNullableString(row.fit_level,) ?? asNullableString(row.fitLevel,),
      runMode: asNullableString(row.run_mode,) ?? asNullableString(row.runMode,),
      requiredBytes: asNullableNumber(row.required_bytes,) ?? asNullableNumber(row.requiredBytes,),
      availableBytes: asNullableNumber(row.available_bytes,) ?? asNullableNumber(row.availableBytes,),
    }));
}

/** @param data - the downloads bridge payload
 * @returns one row per download job */
function normalizeDownloadRows(data: unknown,): HonkboxDownloadRow[] {
  return rowsFrom(data,).map((row,) => ({
    id: asNullableString(row.id,) ?? asNullableString(row.file,) ?? "",
    state: asNullableString(row.state,) ?? "unknown",
    kind: asNullableString(row.kind,) ?? "unknown",
  }));
}

/** @param data - the catalog search bridge payload
 * @returns one row per search hit */
function normalizeCatalogResults(data: unknown,): HonkboxCatalogResult[] {
  const record = asRecord(data,);
  const rows = Array.isArray(record.results,) ? record.results : rowsFrom(data,);
  return rows.map((row,) => asRecord(row,))
    .filter((row,) => typeof row.model_id === "string" || typeof row.modelId === "string")
    .map((row,) => ({
      source: asNullableString(row.source,) ?? "",
      modelId: (asNullableString(row.model_id,) ?? asNullableString(row.modelId,)) as string,
      fileCount: Array.isArray(row.files,) ? row.files.length : 0,
    }));
}

/** @param data - the catalog detail bridge payload
 * @returns the projected detail, or null when the shape is unrecognizable */
function normalizeCatalogDetail(data: unknown,): HonkboxCatalogDetail | null {
  const record = asRecord(data,);
  const modelId = asNullableString(record.model_id,) ?? asNullableString(record.modelId,) ??
    asNullableString(record.id,);

  if (!modelId) { return null; }
  const files = Array.isArray(record.files,) ? record.files : [];
  return {
    modelId,
    files: files.map((row,) => asRecord(row,))
      .filter((row,) => typeof row.path === "string" || typeof row.name === "string")
      .map((row,) => ({
        path: (asNullableString(row.path,) ?? asNullableString(row.name,)) as string,
        sha256: asNullableString(row.sha256,),
      })),
  };
}

/** @param data - the dry-run plan bridge payload
 * @returns the projected plan, or null when unrecognizable */
function normalizePlan(data: unknown,): HonkboxDownloadPlan | null {
  const record = asRecord(data,);
  const provider = asNullableString(record.provider,);
  if (!provider || !Array.isArray(record.files,)) { return null; }
  return {
    provider,
    files: record.files.map((row,) => asRecord(row,))
      .filter((row,) => typeof row.path === "string")
      .map((row,) => ({
        path: row.path as string,
        bytes: asNullableNumber(row.bytes,) ?? asNullableNumber(row.size_bytes,),
      })),
    notes: Array.isArray(record.notes,)
      ? record.notes.filter((note,): note is string => typeof note === "string")
      : [],
  };
}

/** @param data - the verify bridge payload
 * @returns the projected verdict, or null when unrecognizable */
function normalizeVerify(data: unknown,): HonkboxVerifyResult | null {
  const record = asRecord(data,);
  const state = asNullableString(record.state,);
  return state
    ? {
      state,
      sha256: asNullableString(record.sha256,),
      bytes: asNullableNumber(record.bytes,) ?? asNullableNumber(record.size_bytes,),
    }
    : null;
}

/**
 * One bridge read: HTTP errors throw with the server message; in-band
 * bridge states ride along for the caller to project.
 * @param url - admin bridge URL
 * @param init - optional fetch init (POST proxies)
 * @returns the bridge state plus payload
 * @throws {Error} on HTTP failure or malformed JSON
 */
async function bridgeRead(url: string, init?: RequestInit,): Promise<{ state: string; data: unknown }> {
  const res = await apiFetch(url, { headers: { Accept: "application/json", }, ...init, },);
  if (!res.ok) {
    const body = jsonParseOr<{ message?: string; error?: string }>(await res.text(), {},);
    throw new Error(body.message ?? body.error ?? "Could not load honkbox data",);
  }

  const parsed = (await safeResponseJson(res,)) as { state?: unknown; data?: unknown } | null;
  if (parsed === null) { throw new Error("Malformed JSON response",); }
  return { state: typeof parsed.state === "string" ? parsed.state : "unavailable", data: parsed.data, };
}

/**
 * Build a fresh honkbox panel state.
 * @returns {AdminHonkboxState}
 */
export function createAdminHonkbox(): AdminHonkboxState {
  return {
    status: unavailableStatus(),
    loading: false,
    error: "",
    modelState: "idle",
    modelsLoading: false,
    modelsError: "",
    models: [],
    fitRows: [],
    downloads: [],
    catalogQuery: "",
    catalogSource: "",
    catalogLoading: false,
    catalogError: "",
    catalogResults: [],
    catalogDetail: null,
    planKind: "llm",
    planRepo: "",
    planFile: "",
    planLoading: false,
    planError: "",
    plan: null,
    verifyKind: "llm",
    verifyPath: "",
    verifyLoading: false,
    verifyError: "",
    verifyResult: null,

    async init() {
      await this.loadStatus();
    },

    async loadStatus() {
      if (this.loading) { return; }
      this.loading = true;
      this.error = "";
      try {
        const res = await apiFetch(HONKBOX_STATUS_URL, { headers: { Accept: "application/json", }, },);
        if (!res.ok) {
          const body = jsonParseOr<{ message?: string; error?: string }>(await res.text(), {},);
          this.error = body.message ?? body.error ?? "Could not load honkbox status";
          return;
        }

        const parsed2 = (await safeResponseJson(res,)) as (Partial<HonkboxStatus>) | null;
        if (parsed2 === null) { throw new Error("Malformed JSON response",); }
        this.status = normalizeStatus(parsed2,);
      } catch (error) {
        this.error = error instanceof Error ? error.message : "Could not load honkbox status";
      } finally {
        this.loading = false;
      }
    },

    async loadModels() {
      if (this.modelsLoading) { return; }
      this.modelsLoading = true;
      this.modelsError = "";
      this.modelState = "loading";
      try {
        const modelsRead = await bridgeRead(HONKBOX_MODELS_URL,);
        const fitRead = await bridgeRead(HONKBOX_FIT_URL,);
        const downloadsRead = await bridgeRead(HONKBOX_DOWNLOADS_URL,);

        if (modelsRead.state === "ok") {
          this.modelState = "ok";
          this.models = rowsFrom(modelsRead.data,)
            .filter((row,) => typeof row.id === "string")
            .map((row,) => ({
              id: row.id as string,
              slug: typeof row.slug === "string" ? row.slug : row.id as string,
              kind: typeof row.kind === "string" ? row.kind : "unknown",
            }));

          this.fitRows = fitRead.state === "ok" ? normalizeFitRows(fitRead.data,) : [];
          this.downloads = downloadsRead.state === "ok" ? normalizeDownloadRows(downloadsRead.data,) : [];
        } else {
          this.modelState = "unavailable";
          this.models = [];
          this.fitRows = [];
          this.downloads = [];
        }
      } catch (error) {
        this.modelState = "error";
        this.modelsError = error instanceof Error ? error.message : "Could not load honkbox models";
      } finally {
        this.modelsLoading = false;
      }
    },

    async searchCatalog() {
      if (this.catalogLoading) { return; }
      this.catalogLoading = true;
      this.catalogError = "";
      try {
        const params = new URLSearchParams();
        if (this.catalogQuery.trim()) { params.set("q", this.catalogQuery.trim(),); }
        if (this.catalogSource.trim()) { params.set("source", this.catalogSource.trim(),); }
        const query = params.toString();
        const read = await bridgeRead(query ? `${HONKBOX_CATALOG_SEARCH_URL}?${query}` : HONKBOX_CATALOG_SEARCH_URL,);
        if (read.state === "ok") {
          this.catalogResults = normalizeCatalogResults(read.data,);
        } else {
          this.catalogResults = [];
          this.catalogError = `Catalog search ${read.state}`;
        }
      } catch (error) {
        this.catalogError = error instanceof Error ? error.message : "Could not search the honkbox catalog";
      } finally {
        this.catalogLoading = false;
      }
    },

    async loadCatalogDetail(source: string, modelId: string,) {
      this.catalogError = "";
      try {
        const read = await bridgeRead(`${HONKBOX_CATALOG_DETAIL_URL}/${encodeURIComponent(source,)}/${modelId}`,);
        this.catalogDetail = read.state === "ok" ? normalizeCatalogDetail(read.data,) : null;
        if (read.state !== "ok") { this.catalogError = `Catalog detail ${read.state}`; }
      } catch (error) {
        this.catalogDetail = null;
        this.catalogError = error instanceof Error ? error.message : "Could not load catalog detail";
      }
    },

    async submitPlan() {
      if (this.planLoading) { return; }
      this.planLoading = true;
      this.planError = "";
      try {
        const payload = safeJsonStringify({
          kind: this.planKind,
          ...(this.planRepo.trim() ? { repo: this.planRepo.trim(), } : {}),
          ...(this.planFile.trim() ? { file: this.planFile.trim(), } : {}),
          dryRun: true,
        },);

        const read = await bridgeRead(HONKBOX_DOWNLOADS_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: payload.ok ? payload.value : undefined,
        },);

        this.plan = read.state === "ok" ? normalizePlan(read.data,) : null;
        if (read.state !== "ok") { this.planError = `Download plan ${read.state}`; }
      } catch (error) {
        this.plan = null;
        this.planError = error instanceof Error ? error.message : "Could not plan the honkbox download";
      } finally {
        this.planLoading = false;
      }
    },

    async verifyDownload() {
      if (this.verifyLoading) { return; }
      this.verifyLoading = true;
      this.verifyError = "";
      try {
        const payload = safeJsonStringify({ kind: this.verifyKind, path: this.verifyPath.trim(), },);
        const read = await bridgeRead(HONKBOX_DOWNLOAD_VERIFY_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: payload.ok ? payload.value : undefined,
        },);

        this.verifyResult = read.state === "ok" ? normalizeVerify(read.data,) : null;
        if (read.state !== "ok") { this.verifyError = `Download verify ${read.state}`; }
      } catch (error) {
        this.verifyResult = null;
        this.verifyError = error instanceof Error ? error.message : "Could not verify the honkbox download";
      } finally {
        this.verifyLoading = false;
      }
    },
  };
}

(globalThis as unknown as Record<string, unknown>).adminHonkbox = createAdminHonkbox;
