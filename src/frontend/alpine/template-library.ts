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
import { getThrownErrorMessage, } from "../fe-fetch";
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

interface TemplatePreview {
  id: string;
  modality: string;
  body: string;
  systemPrompt: string;
  tokenCount: number | null;
  image: unknown;
  hint: string;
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
    preview: null as TemplatePreview | null,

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
          this.error = t("templates.loadFailed",);
        }
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("templates.loadFailed",),);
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
          this.error = t("templates.loadOneFailed",);
          return;
        }

        const body = await safeResponseJson(res,) as Record<string, any>;
        if (body === null) {
          throw new Error("Malformed JSON response",);
        }

        const tpl = body.template as TemplateDetail;
        this.editingId = tpl.isPreset ? "" : tpl.id;
        const payloadResult = safeJsonStringify(tpl.payload, 2,);
        const payload = payloadResult.ok ? payloadResult.value : "";
        if (tpl.isPreset) {
          // Presets are read-only; open a copy for the user to own.
          this.draft = {
            name: `${tpl.name} (copy)`,
            modality: tpl.modality,
            description: tpl.description ?? "",
            payload,
          };
        } else {
          this.draft = {
            name: tpl.name,
            modality: tpl.modality,
            description: tpl.description ?? "",
            payload,
          };
        }
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("templates.loadOneFailed",),);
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
          this.error = t("templates.invalidPayload",);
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
          this.error = typeof body.message === "string" ? body.message : t("templates.saveFailed",);
          return;
        }

        this.draft = null;
        this.editingId = "";
        await this.load();
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("templates.saveFailed",),);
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
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("templates.deleteFailed",),);
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async exportPack() {
      try {
        const res = await apiFetch("/api/v1/templates/export",);
        if (!res.ok) {
          this.error = t("templates.exportFailed",);
          return;
        }

        const body = await safeResponseJson(res,) as Record<string, any>;
        if (body === null) {
          throw new Error("Malformed JSON response",);
        }

        const packResult = safeJsonStringify(body, 2,);
        if (!packResult.ok) {
          this.error = t("templates.exportFailed",);
          return;
        }

        const blob = new Blob([packResult.value,], { type: "application/json", },);
        const url = URL.createObjectURL(blob,);
        const a = document.createElement("a",);
        a.href = url;
        a.download = "template-pack.json";
        a.click();
        URL.revokeObjectURL(url,);
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("templates.exportFailed",),);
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
          this.error = t("templates.importFailed",);
          return;
        }

        const pack = packResult.value;
        const res = await apiFetch("/api/v1/templates/import", {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody(pack,),
        },);

        if (!res.ok) {
          this.error = t("templates.importFailed",);
          return;
        }

        await this.load();
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("templates.importFailed",),);
      }
    },

    /**
     * Preview a template via POST /api/v1/templates/:id/apply with an empty
     * context (no actorId/chatId in this component state, so they are omitted;
     * the backend 400 for missing context surfaces via `error`). Workflow
     * templates are not applied here — the button is disabled with a hint.
     * @param tpl - template row to preview
     * @returns {Promise<void>}
     */
    async applyPreview(tpl: TemplateSummary,) {
      this.error = "";
      if (tpl.modality === "workflow") {
        this.preview = {
          id: tpl.id,
          modality: tpl.modality,
          body: "",
          systemPrompt: "",
          tokenCount: null,
          image: null,
          hint: t("templates.previewWorkflowHint",),
        };

        return;
      }

      try {
        const res = await apiFetch(`/api/v1/templates/${encodeURIComponent(tpl.id,)}/apply`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ context: {}, },),
        },);

        if (!res.ok) {
          const body = (await safeResponseJson(res,) ?? ({})) as { message?: unknown };
          this.error = typeof body.message === "string" ? body.message : t("templates.previewFailed",);
          return;
        }

        const body = await safeResponseJson(res,) as Record<string, any> | null;
        if (body === null) { throw new Error("Malformed JSON response",); }
        const result = (body.data ?? body) as Record<string, any>;
        this.preview = {
          id: tpl.id,
          modality: tpl.modality,
          body: typeof result.body === "string" ? result.body : "",
          systemPrompt: typeof result.systemPrompt === "string" ? result.systemPrompt : "",
          tokenCount: typeof result.tokenCount === "number" ? result.tokenCount : null,
          image: result.image ?? result.skeleton ?? null,
          hint: "",
        };
      } catch (error) {
        this.error = getThrownErrorMessage(error, t("templates.previewFailed",),);
      }
    },

    autoResize(el: HTMLTextAreaElement,) {
      autoResizeImpl(el,);
    },
  };
};
