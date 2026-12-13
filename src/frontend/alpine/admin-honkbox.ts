// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 270
// Measured 266 code lines (2026-12-13): the read-only admin projection owns
// the status models, normalizers and four L1 bridge callers in one module.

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
import { jsonParseOr, } from "./json";

/** `GET /api/v1/admin/honkbox/status`. */
export const HONKBOX_STATUS_URL = "/api/v1/admin/honkbox/status";

/** `GET /api/v1/admin/honkbox/models` (L1 bridge read). */
export const HONKBOX_MODELS_URL = "/api/v1/admin/honkbox/models";

/** `GET /api/v1/admin/honkbox/fit` (L1 bridge read). */
export const HONKBOX_FIT_URL = "/api/v1/admin/honkbox/fit";

/** `GET /api/v1/admin/honkbox/downloads` (L1 bridge read). */
export const HONKBOX_DOWNLOADS_URL = "/api/v1/admin/honkbox/downloads";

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
  fitSummary: string;
  downloadsSummary: string;
  /** Alpine lifecycle hook — loads the current status. */
  init(): Promise<void>;
  /** Reload the status from the server. */
  loadStatus(): Promise<void>;
  /** Load the read-only model-lifecycle reads (models/fit/downloads). */
  loadModels(): Promise<void>;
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
  };
}

/** One installed-model row as projected for the panel. */
export interface HonkboxModelSummary {
  id: string;
  slug: string;
  kind: string;
}

/** Rows of a bridge payload: a bare array or its `data` member. */
function rowsFrom(data: unknown,): Record<string, unknown>[] {
  const list = Array.isArray(data,) ? data : asRecord(data,).data;
  return Array.isArray(list,) ? list.map((row,) => asRecord(row,)) : [];
}

/**
 * One-line summary of a fit/downloads payload. The wire shape is honkbox-owned
 * and unknown here, so this reports only entry counts or top-level keys.
 */
function summarize(data: unknown,): string {
  if (Array.isArray(data,)) { return `${String(data.length,)} entries`; }
  const record = asRecord(data,);
  if (Array.isArray(record.data,)) { return `${String(record.data.length,)} entries`; }
  const keys = Object.keys(record,);
  return keys.length > 0 ? keys.join(", ",) : "";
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
    fitSummary: "",
    downloadsSummary: "",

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
        const read = async (url: string,): Promise<{ state: string; data: unknown }> => {
          const res = await apiFetch(url, { headers: { Accept: "application/json", }, },);
          if (!res.ok) {
            const body = jsonParseOr<{ message?: string; error?: string }>(await res.text(), {},);
            throw new Error(body.message ?? body.error ?? "Could not load honkbox models",);
          }

          const parsed = (await safeResponseJson(res,)) as { state?: unknown; data?: unknown } | null;
          if (parsed === null) { throw new Error("Malformed JSON response",); }
          return {
            state: typeof parsed.state === "string" ? parsed.state : "unavailable",
            data: parsed.data,
          };
        };

        const modelsRead = await read(HONKBOX_MODELS_URL,);
        const fitRead = await read(HONKBOX_FIT_URL,);
        const downloadsRead = await read(HONKBOX_DOWNLOADS_URL,);

        if (modelsRead.state === "ok") {
          this.modelState = "ok";
          this.models = rowsFrom(modelsRead.data,)
            .filter((row,) => typeof row.id === "string")
            .map((row,) => ({
              id: row.id as string,
              slug: typeof row.slug === "string" ? row.slug : row.id as string,
              kind: typeof row.kind === "string" ? row.kind : "unknown",
            }));

          this.fitSummary = fitRead.state === "ok" ? summarize(fitRead.data,) : "";
          this.downloadsSummary = downloadsRead.state === "ok" ? summarize(downloadsRead.data,) : "";
        } else {
          this.modelState = "unavailable";
          this.models = [];
          this.fitSummary = "";
          this.downloadsSummary = "";
        }
      } catch (error) {
        this.modelState = "error";
        this.modelsError = error instanceof Error ? error.message : "Could not load honkbox models";
      } finally {
        this.modelsLoading = false;
      }
    },
  };
}

(globalThis as unknown as Record<string, unknown>).adminHonkbox = createAdminHonkbox;
