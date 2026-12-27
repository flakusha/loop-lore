// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Prompt Template Library browser (FEAT-065) — settings modal "Templates" tab.
 *
 * Lists the user's templates (plus LLM presets) from GET /api/v1/templates, with
 * create / edit / delete, JSON payload preview, and pack import/export via
 * POST /api/v1/templates/import and GET /api/v1/templates/export.
 */
import { safeResponseJson, } from "../../utils";
import { autoResize as autoResizeImpl, } from "./auto-resize";
import { t, } from "./i18n";
import { jsonBody, safeJsonParse, safeJsonStringify, } from "./json";

interface TemplateSummary {
  id: string;
  modality: string;
  name: string;
  description: string | null;
  detail_level: string;
  isPreset: boolean;
  isOwner: boolean;
}

interface TemplateDetail extends TemplateSummary {
  payload: Record<string, unknown>;
}

(globalThis as unknown as Record<string, unknown>).templateLibrary = function() {
  return {
    open: false,
    loading: false,
    error: "",
    modality: "",
    templates: [] as TemplateSummary[],
    editingId: "" as string,
    draft: null as { name: string; modality: string; description: string; payload: string } | null,
    saving: false,

    /**
     * @returns {Promise<void>}
     */
    async load() {
      this.loading = true;
      this.error = "";
      try {
        const q = this.modality ? `?modality=${encodeURIComponent(this.modality,)}` : "";
        const res = await apiFetch(`/api/v1/templates${q}`,);
        if (res.ok) {
          const body = await safeResponseJson(res,) as Record<string, any>;
          if (body === null) {
            throw new Error("Malformed JSON response",);
          }

          this.templates = body.templates ?? [];
        } else {
          this.error = "Failed to load templates";
        }
      } catch {
        this.error = "Failed to load templates";
      } finally {
        this.loading = false;
      }
    },

    /**
     * @returns {void}
     */
    startCreate() {
      this.editingId = "";
      this.draft = { name: "", modality: "image", description: "", payload: '{\n  "templateBody": ""\n}', };
    },

    /**
     * @param {string} id
     * @returns {Promise<void>}
     */
    async startEdit(id: string,) {
      try {
        const res = await apiFetch(`/api/v1/templates/${encodeURIComponent(id,)}`,);
        if (!res.ok) {
          this.error = "Failed to load template";
          return;
        }

        const body = await safeResponseJson(res,) as Record<string, any>;
        if (body === null) {
          throw new Error("Malformed JSON response",);
        }

        const t = body.template as TemplateDetail;
        this.editingId = t.isPreset ? "" : t.id;
        const payloadResult = safeJsonStringify(t.payload, 2,);
        const payload = payloadResult.ok ? payloadResult.value : "";
        if (t.isPreset) {
          // Presets are read-only; open a copy for the user to own.
          this.draft = {
            name: `${t.name} (copy)`,
            modality: t.modality,
            description: t.description ?? "",
            payload,
          };
        } else {
          this.draft = {
            name: t.name,
            modality: t.modality,
            description: t.description ?? "",
            payload,
          };
        }
      } catch {
        this.error = "Failed to load template";
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async save() {
      if (!this.draft) { return; }
      this.saving = true;
      this.error = "";
      try {
        const payloadResult = safeJsonParse<unknown>(this.draft.payload,);
        if (!payloadResult.ok) {
          this.error = "Payload is not valid JSON";
          return;
        }

        const payload = payloadResult.value;
        const input = {
          name: this.draft.name,
          modality: this.draft.modality,
          description: this.draft.description || undefined,
          payload,
        };

        const res = this.editingId
          ? await apiFetch(`/api/v1/templates/${encodeURIComponent(this.editingId,)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json", },
            body: jsonBody(input,),
          },)
          : await apiFetch("/api/v1/templates", {
            method: "POST",
            headers: { "Content-Type": "application/json", },
            body: jsonBody(input,),
          },);

        if (!res.ok) {
          const body = (await safeResponseJson(res,) ?? ({})) as { message?: unknown };
          this.error = typeof body.message === "string" ? body.message : "Save failed";
          return;
        }

        this.draft = null;
        this.editingId = "";
        await this.load();
      } finally {
        this.saving = false;
      }
    },

    /**
     * @param {string} id
     * @returns {Promise<void>}
     */
    async remove(id: string,) {
      if (!confirm(t("templates.confirmDelete",),)) { return; }
      try {
        await apiFetch(`/api/v1/templates/${encodeURIComponent(id,)}`, { method: "DELETE", },);
        await this.load();
      } catch {
        this.error = "Delete failed";
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async exportPack() {
      try {
        const res = await apiFetch("/api/v1/templates/export",);
        if (!res.ok) {
          this.error = "Export failed";
          return;
        }

        const body = await safeResponseJson(res,) as Record<string, any>;
        if (body === null) {
          throw new Error("Malformed JSON response",);
        }

        const packResult = safeJsonStringify(body, 2,);
        if (!packResult.ok) {
          this.error = "Export failed";
          return;
        }

        const blob = new Blob([packResult.value,], { type: "application/json", },);
        const url = URL.createObjectURL(blob,);
        const a = document.createElement("a",);
        a.href = url;
        a.download = "template-pack.json";
        a.click();
        URL.revokeObjectURL(url,);
      } catch {
        this.error = "Export failed";
      }
    },

    /**
     * @param {File} file
     * @returns {Promise<void>}
     */
    async importPack(file: File,) {
      this.error = "";
      try {
        const packResult = safeJsonParse<unknown>(await file.text(),);
        if (!packResult.ok) {
          this.error = "Import failed";
          return;
        }

        const pack = packResult.value;
        const res = await apiFetch("/api/v1/templates/import", {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody(pack,),
        },);

        if (!res.ok) {
          this.error = "Import failed";
          return;
        }

        await this.load();
      } catch {
        this.error = "Import failed";
      }
    },

    autoResize(el: HTMLTextAreaElement,) {
      autoResizeImpl(el,);
    },
  };
};
