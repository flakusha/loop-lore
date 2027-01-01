// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Admin config schema + values page ──
// Speaks the JSON contract in src/routes/admin/system-config.ts
// (mounted at /api/v1/admin via src/routes/admin/index.ts):
//   GET   /api/v1/admin/config-schema    (read-only JSON Schema viewer)
//   GET   /api/v1/admin/system-config    (persisted values, secrets redacted)
//   PATCH /api/v1/admin/system-config    ({ key, value } — backend validates
//                                         budget/age-gate values server-side)
// The backend PATCH accepts any flat key, so this panel restricts edits to
// canonical keys: only keys already persisted (returned by GET) are editable,
// and redacted secret values are never written back. The schema tree is a
// read-only viewer — its dotted file-config paths are NOT flat system_config
// keys and are never submitted as such.

import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { t, } from "./i18n";
import { jsonBody, } from "./json";

const BASE = "/api/v1/admin";
const REDACTED = "***REDACTED***";

export interface ConfigSchemaField {
  path: string;
  type: string;
  description: string;
  enum: string[];
  requiresRestart: boolean;
  hotApply: boolean;
}

export interface ConfigValueEntry {
  key: string;
  value: string;
  description: string | null;
  requires_restart: boolean;
  per_chat_overridable: boolean;
}

interface SchemaNode {
  type?: unknown;
  description?: unknown;
  enum?: unknown;
  properties?: Record<string, SchemaNode>;
}

interface ConfigSchemaResponse {
  properties?: Record<string, SchemaNode>;
  requires_restart_keys?: string[];
  hot_apply_paths?: string[];
}

/**
 * Flatten a nested JSON-Schema `properties` tree into dotted leaf paths.
 * @param schema - parsed GET /config-schema body
 * @returns leaf fields with type/description/enum and restart/hot-apply flags
 */
export function flattenConfigSchema(schema: ConfigSchemaResponse,): ConfigSchemaField[] {
  const restartKeys = new Set(schema.requires_restart_keys ?? [],);
  const hotApplyPaths = new Set(schema.hot_apply_paths ?? [],);
  const fields: ConfigSchemaField[] = [];
  const walk = (node: SchemaNode, path: string,) => {
    const props = node.properties;
    if (props && Object.keys(props,).length > 0) {
      for (const [name, child,] of Object.entries(props,)) {
        walk(child, path ? `${path}.${name}` : name,);
      }

      return;
    }

    fields.push({
      path,
      type: typeof node.type === "string" ? node.type : "",
      description: typeof node.description === "string" ? node.description : "",
      enum: Array.isArray(node.enum,) ? node.enum.map(String,) : [],
      requiresRestart: restartKeys.has(path,),
      hotApply: hotApplyPaths.has(path,),
    },);
  };

  for (const [name, child,] of Object.entries(schema.properties ?? {},)) {
    walk(child, name,);
  }

  return fields;
}

export function createConfigSchemaPage() {
  return {
    csFields: [] as ConfigSchemaField[],
    csValues: [] as ConfigValueEntry[],
    csDrafts: {} as Record<string, string>,
    csRequiresRestartKeys: [] as string[],
    csHotApplyPaths: [] as string[],
    csRestartRequired: false,
    csBusy: false,
    csStatus: "",
    csError: "",

    /**
     * @returns {Promise<void>}
     */
    async init() {
      await this.run(async () => {
        const results = await Promise.allSettled([this.loadSchema(), this.loadValues(),],);
        const failed = results.find((r,) => r.status === "rejected");
        if (failed?.status === "rejected") { throw failed.reason; }
      },);
    },

    /**
     * @returns {Promise<void>}
     */
    async loadSchema() {
      const res = await apiFetch(`${BASE}/config-schema`,);
      const d = await safeResponseJson(res,) as ConfigSchemaResponse | null;
      if (d === null) { throw new Error("Malformed JSON response",); }
      this.csRequiresRestartKeys = d.requires_restart_keys ?? [];
      this.csHotApplyPaths = d.hot_apply_paths ?? [];
      this.csFields = flattenConfigSchema(d,);
    },

    /**
     * @returns {Promise<void>}
     */
    async loadValues() {
      const res = await apiFetch(`${BASE}/system-config`,);
      const d = await safeResponseJson(res,) as ConfigValueEntry[] | { data?: ConfigValueEntry[] } | null;
      if (d === null) { throw new Error("Malformed JSON response",); }
      this.csValues = Array.isArray(d,) ? d : d.data ?? [];
    },

    /**
     * Canonical editable keys are exactly the persisted keys: the backend
     * PATCH would accept arbitrary keys, and this panel must not invent any.
     * @param {string} key
     * @returns {boolean}
     */
    isEditableKey(key: string,) {
      const entry = this.csValues.find((v,) => v.key === key);
      return entry !== undefined && entry.value !== REDACTED;
    },

    /**
     * @param {string} key
     * @returns {Promise<void>}
     */
    async saveValue(key: string,) {
      const value = this.csDrafts[key];
      if (value === undefined || !this.isEditableKey(key,)) { return; }
      await this.run(async () => {
        const res = await apiFetch(`${BASE}/system-config`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ key, value, },),
        },);

        const d = await safeResponseJson(res,) as { requires_restart?: boolean } | null;
        this.csRestartRequired = d?.requires_restart === true;
        delete this.csDrafts[key];
        this.csStatus = this.csRestartRequired
          ? t("admin.configSchema.restartRequired",)
          : t("admin.configSchema.saved",);

        await this.loadValues();
      },);
    },

    /**
     * @param {() => Promise<void>} fn
     * @returns {Promise<void>}
     */
    async run(fn: () => Promise<void>,) {
      this.csBusy = true;
      this.csError = "";
      this.csStatus = "";
      try {
        await fn();
      } catch (error) {
        this.csError = getThrownErrorMessage(error, t("errors.loadFailed",),);
      } finally {
        this.csBusy = false;
      }
    },
  };
}

(globalThis as unknown as Record<string, unknown>).configSchemaPage = createConfigSchemaPage;
