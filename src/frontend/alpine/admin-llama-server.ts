// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin llama-server status panel state.
 *
 *   GET /api/v1/admin/llama-server/status — config mode, binary probe, router models
 *
 * Read-only: the panel displays the configured mode (router when modelPath is
 * absent), the binary introspection, and the live router probe. Failures are
 * reported verbatim; nothing is inferred beyond the server contract.
 */
import { safeResponseJson, } from "../../utils";
import { errorFromResponse, } from "./errors";
import { t, } from "./i18n";

/** Configured llama.cpp auto-start mode. */
export interface LlamaServerConfigStatus {
  enabled: boolean;
  port: number | null;
  modelPath: string | null;
  routerMode: boolean;
}

/** Resolved llama-server binary introspection. */
export interface LlamaServerBinaryStatus {
  path: string | null;
  ok: boolean;
  version: string | null;
  devices: string[];
  presets: string[];
  detail: string;
}

/** One router model entry shown by the panel. */
export interface LlamaServerRouterModel {
  id: string;
  source: string | null;
  status: string | null;
  contextLength: number | null;
  ownedBy: string | null;
}

/** Live router probe view. */
export interface LlamaServerRouterStatus {
  baseUrl: string;
  ok: boolean;
  role: string | null;
  buildInfo: string | null;
  models: LlamaServerRouterModel[];
  reason: string | null;
  detail: string;
  httpStatus: number | null;
}

/** Status payload from GET /api/v1/admin/llama-server/status. */
export interface LlamaServerStatus {
  config: LlamaServerConfigStatus;
  binary: LlamaServerBinaryStatus;
  router: LlamaServerRouterStatus;
}

/** Alpine component state for the llama-server panel. */
export interface AdminLlamaServerState {
  status: LlamaServerStatus;
  loading: boolean;
  error: string;
  /** Alpine lifecycle hook — loads the current status. */
  init(): Promise<void>;
  /** Reload the status snapshot. */
  loadStatus(): Promise<void>;
}

function asRecord(value: unknown,): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : {};
}

function stringOrNull(value: unknown,): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function numberOrNull(value: unknown,): number | null {
  return typeof value === "number" && Number.isFinite(value,) ? value : null;
}

function stringArray(value: unknown,): string[] {
  return Array.isArray(value,)
    ? value.filter((item,): item is string => typeof item === "string" && item.length > 0)
    : [];
}

function normalizeModel(raw: unknown,): LlamaServerRouterModel | null {
  const entry = asRecord(raw,);
  const id = stringOrNull(entry.id,);
  if (id === null) { return null; }
  return {
    id,
    source: stringOrNull(entry.source,),
    status: stringOrNull(entry.status,),
    contextLength: numberOrNull(entry.contextLength,),
    ownedBy: stringOrNull(entry.ownedBy,),
  };
}

/**
 * Keep only the contracted fields and coerce malformed payloads to safe
 * defaults; model entries without an id are dropped.
 * @param body - parsed response body
 * @returns {LlamaServerStatus}
 */
export function normalizeStatus(body: unknown,): LlamaServerStatus {
  const root = asRecord(body,);
  const config = asRecord(root.config,);
  const binary = asRecord(root.binary,);
  const router = asRecord(root.router,);
  const modelPath = stringOrNull(config.modelPath,);
  const routerMode = typeof config.routerMode === "boolean" ? config.routerMode : modelPath === null;
  const modelsRaw = router.models;
  const models = Array.isArray(modelsRaw,)
    ? modelsRaw.map((raw,) => normalizeModel(raw,)).filter((model,): model is LlamaServerRouterModel => model !== null)
    : [];

  return {
    config: {
      enabled: config.enabled === true,
      port: numberOrNull(config.port,),
      modelPath,
      routerMode,
    },
    binary: {
      path: stringOrNull(binary.path,),
      ok: binary.ok === true,
      version: stringOrNull(binary.version,),
      devices: stringArray(binary.devices,),
      presets: stringArray(binary.presets,),
      detail: typeof binary.detail === "string" ? binary.detail : "",
    },
    router: {
      baseUrl: typeof router.baseUrl === "string" ? router.baseUrl : "",
      ok: router.ok === true,
      role: stringOrNull(router.role,),
      buildInfo: stringOrNull(router.buildInfo,),
      models,
      reason: stringOrNull(router.reason,),
      detail: typeof router.detail === "string" ? router.detail : "",
      httpStatus: numberOrNull(router.httpStatus,),
    },
  };
}

/**
 * Build a fresh llama-server panel state.
 * @returns {AdminLlamaServerState}
 */
export function createAdminLlamaServer(): AdminLlamaServerState {
  return {
    status: normalizeStatus({},),
    loading: false,
    error: "",

    async init() {
      await this.loadStatus();
    },

    async loadStatus() {
      if (this.loading) { return; }
      this.loading = true;
      this.error = "";
      try {
        const res = await apiFetch("/api/v1/admin/llama-server/status", { headers: { Accept: "application/json", }, },);
        if (!res.ok) {
          this.error = await errorFromResponse(res, "admin.localModels.llamaServer.loadFailed",);
          return;
        }

        const parsed = (await safeResponseJson(res,)) as unknown;
        if (parsed === null) { throw new Error("Malformed JSON response",); }
        this.status = normalizeStatus(parsed,);
      } catch (error) {
        this.error = error instanceof Error ? error.message : t("admin.localModels.llamaServer.loadFailed",);
      } finally {
        this.loading = false;
      }
    },
  };
}

(globalThis as unknown as Record<string, unknown>).adminLlamaServer = createAdminLlamaServer;
