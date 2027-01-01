// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Admin SD templates panel ──
// Speaks the routes in src/routes/admin/sd-templates.ts (mounted at
// /api/v1/admin/sd-templates via src/routes/v1/admin-surface.ts):
//   GET    /                  -> { [id]: { id?, name?, content?, description? } }
//   POST   /                  { id, name, content, description? }
//   PUT    /:id               { name?, content?, description? } (each optional)
//   DELETE /:id               -> 204
// Length limits mirror SdTemplateCreateBody / AdminTemplateUpdateBody.

import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { t, } from "./i18n";
import { jsonBody, } from "./json";

const BASE = "/api/v1/admin/sd-templates";

export interface SdTemplateRow {
  id: string;
  name: string;
  content: string;
  description: string;
}

const MAX_ID = 255;
const MAX_NAME = 255;
const MAX_CONTENT = 20_000;
const MAX_DESCRIPTION = 5000;

export function createAdminSdTemplates() {
  return {
    sdTemplates: [] as SdTemplateRow[],
    sdBusy: false,
    sdError: "",
    sdStatus: "",
    sdNewId: "",
    sdNewName: "",
    sdNewContent: "",
    sdNewDescription: "",
    sdEditingId: "",
    sdEditName: "",
    sdEditContent: "",
    sdEditDescription: "",
    sdDeleteTarget: null as SdTemplateRow | null,

    /**
     * @returns {Promise<void>}
     */
    async loadTemplates() {
      await this.run(async () => {
        const res = await apiFetch(BASE,);
        const d = (await safeResponseJson(res,)) as Record<string, unknown> | null;
        if (d === null || typeof d !== "object" || Array.isArray(d,)) {
          throw new Error("Malformed JSON response",);
        }

        this.sdTemplates = Object.entries(d,)
          .map(([key, raw,],) => {
            const p = (raw ?? {}) as Record<string, unknown>;
            return {
              id: String(p.id ?? key,),
              name: String(p.name ?? "",),
              content: String(p.content ?? "",),
              description: String(p.description ?? "",),
            };
          },)
          .sort((a, b,) => a.id.localeCompare(b.id,));
      },);
    },

    /**
     * @returns {Promise<void>}
     */
    async createTemplate() {
      const id = this.sdNewId.trim();
      const name = this.sdNewName.trim();
      if (!id || !name || !this.sdNewContent.trim()) {
        this.sdError = t("admin.sdTemplates.required",);
        return;
      }

      if (
        id.length > MAX_ID || name.length > MAX_NAME ||
        this.sdNewContent.length > MAX_CONTENT || this.sdNewDescription.length > MAX_DESCRIPTION
      ) {
        this.sdError = t("admin.sdTemplates.tooLong",);
        return;
      }

      const description = this.sdNewDescription;
      await this.run(async () => {
        await apiFetch(BASE, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            id,
            name,
            content: this.sdNewContent,
            ...(description.trim() ? { description, } : {}),
          },),
        },);

        this.sdNewId = "";
        this.sdNewName = "";
        this.sdNewContent = "";
        this.sdNewDescription = "";
        await this.loadTemplates();
        this.sdStatus = t("admin.sdTemplates.created",);
      },);
    },

    /**
     * @param {SdTemplateRow} row
     */
    beginEdit(row: SdTemplateRow,) {
      this.sdEditingId = row.id;
      this.sdEditName = row.name;
      this.sdEditContent = row.content;
      this.sdEditDescription = row.description;
      this.sdError = "";
    },

    cancelEdit() {
      this.sdEditingId = "";
    },

    /**
     * @returns {Promise<void>}
     */
    async saveEdit() {
      if (!this.sdEditingId) { return; }
      if (
        this.sdEditName.length > MAX_NAME || this.sdEditContent.length > MAX_CONTENT ||
        this.sdEditDescription.length > MAX_DESCRIPTION
      ) {
        this.sdError = t("admin.sdTemplates.tooLong",);
        return;
      }

      const id = this.sdEditingId;
      await this.run(async () => {
        await apiFetch(`${BASE}/${encodeURIComponent(id,)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            name: this.sdEditName.trim(),
            content: this.sdEditContent,
            description: this.sdEditDescription,
          },),
        },);

        this.sdEditingId = "";
        await this.loadTemplates();
        this.sdStatus = t("admin.sdTemplates.updated",);
      },);
    },

    /**
     * @param {SdTemplateRow} row
     */
    beginDelete(row: SdTemplateRow,) {
      this.sdDeleteTarget = row;
      this.sdError = "";
    },

    cancelDelete() {
      this.sdDeleteTarget = null;
    },

    /**
     * @returns {Promise<void>}
     */
    async confirmDelete() {
      if (!this.sdDeleteTarget) { return; }
      const id = this.sdDeleteTarget.id;
      await this.run(async () => {
        await apiFetch(`${BASE}/${encodeURIComponent(id,)}`, { method: "DELETE", },);
        this.sdDeleteTarget = null;
        await this.loadTemplates();
        this.sdStatus = t("admin.sdTemplates.deleted",);
      },);
    },

    /**
     * @param {() => Promise<void>} fn
     * @returns {Promise<void>}
     */
    async run(fn: () => Promise<void>,) {
      this.sdBusy = true;
      this.sdError = "";
      this.sdStatus = "";
      try {
        await fn();
      } catch (error) {
        this.sdError = getThrownErrorMessage(error, t("errors.loadFailed",),);
      } finally {
        this.sdBusy = false;
      }
    },
  };
}

(globalThis as unknown as Record<string, unknown>).adminSdTemplates = createAdminSdTemplates;
