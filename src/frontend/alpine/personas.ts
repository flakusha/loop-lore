// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { autoResize as autoResizeImpl, } from "./auto-resize";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";
import { fetchProviderList, } from "./provider-list";

const log = rootLog.child({ module: "personas", },);

interface PersonaItem {
  id: string;
  name: string;
  description: string | null;
  title: string | null;
  is_default: string;
  temperature: number | null;
  max_tokens: number | null;
  model: string | null;
}

globalThis.personasPage = function() {
  return {
    personas: [] as PersonaItem[],
    filtered: [] as PersonaItem[],
    search: "",
    loading: true,
    saving: false,
    error: "",
    formName: "",
    formTitle: "",
    formDescription: "",
    formIsDefault: false,
    formModel: "",
    formMaxTokens: "" as string | number,
    formTemperature: "" as string | number,
    personaAvailableModels: [] as string[],
    /** Why the model suggestions are unavailable; empty when they loaded. */
    personaModelsNotice: "",

    /**
     * @returns {Promise<void>}
     */
    async init() {
      await this.loadPersonas();
      await this.loadPersonaModels();
    },

    /**
     * Load the model suggestions for the persona form. The provider list is
     * admin-gated, so a non-admin gets a 403: the suggestions stay empty and
     * the notice says why instead of the list silently disappearing.
     * @returns {Promise<void>}
     */
    async loadPersonaModels() {
      const outcome = await fetchProviderList();
      this.personaModelsNotice = outcome.notice;
      if (outcome.notice !== "") { return; }

      const models: string[] = [];
      for (const p of outcome.providers) {
        if (p.status !== "healthy") { continue; }
        await this._collectModelsForProvider(p.name, models,);
      }

      this.personaAvailableModels = models;
    },

    /**
     * @param {string} providerName
     * @param {string[]} models
     * @returns {Promise<void>}
     */
    async _collectModelsForProvider(providerName: string, models: string[],) {
      try {
        const modelsRes = await apiFetch(`/api/v1/admin/providers/${providerName}/models`, {
          headers: { Accept: "application/json", },
        },);

        if (!modelsRes.ok) { return; }
        const modelsData = await safeResponseJson(modelsRes,) as Record<string, any>;
        if (modelsData === null) {
          throw new Error("Malformed JSON response",);
        }

        const discovered = modelsData.models || [];
        for (const m of discovered) {
          if (!models.includes(m.id,)) { models.push(m.id,); }
        }
      } catch {
        /* skip provider */
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async loadPersonas() {
      this.loading = true;
      this.error = "";
      try {
        const res = await apiFetch("/api/v1/personas", { headers: { Accept: "application/json", }, },);
        if (!res.ok) {
          this.error = t("errors.loadFailed",);
          return;
        }

        const data = await safeResponseJson(res,) as Record<string, any>;
        if (data === null) {
          throw new Error("Malformed JSON response",);
        }

        this.personas = Array.isArray(data,) ? data : [];
        this.filterList();
      } catch (error) {
        log.warn("loadPersonas failed", { error: String(error,), },);
        this.error = getThrownErrorMessage(error, t("errors.loadFailed",),);
      }

      this.loading = false;
    },

    /**
     * @returns {void}
     */
    filterList() {
      const q = this.search.toLowerCase().trim();
      if (!q) {
        this.filtered = this.personas;
        return;
      }

      const out: PersonaItem[] = [];
      const personas = this.personas;
      for (const p of personas) { if (p.name.toLowerCase().includes(q,)) { out.push(p,); } }
      this.filtered = out;
    },

    /**
     * @returns {void}
     */
    newPersona() {
      if (!globalThis.Alpine) { return; }
      const ui = Alpine.store("ui",);
      ui.activePersona = null;
      this.formName = "";
      this.formTitle = "";
      this.formDescription = "";
      this.formIsDefault = false;
      this.formModel = "";
      this.formMaxTokens = "";
      this.formTemperature = "";
      ui.showPersonaForm = true;
    },

    /**
     * @param {PersonaItem} p
     * @returns {void}
     */
    editPersona(p: PersonaItem,) {
      if (!globalThis.Alpine) { return; }
      const ui = Alpine.store("ui",);
      ui.activePersona = p;
      this.formName = p.name;
      this.formTitle = p.title || "";
      this.formDescription = p.description || "";
      this.formIsDefault = p.is_default === "default";
      this.formModel = p.model || "";
      this.formMaxTokens = p.max_tokens ?? "";
      this.formTemperature = p.temperature ?? "";
      ui.showPersonaForm = true;
    },

    /**
     * @returns {Promise<void>}
     */
    async savePersona() {
      const name = this.formName.trim();
      if (!name) { return; }

      if (!globalThis.Alpine) { return; }
      const ui = Alpine.store("ui",);
      const active = ui.activePersona as PersonaItem | null;
      this.saving = true;

      try {
        const url = active ? `/api/v1/personas/${active.id}` : "/api/v1/personas";
        const method = active ? "PATCH" : "POST";
        const body: Record<string, unknown> = { name, };
        if (this.formTitle) { body.title = this.formTitle; }
        if (this.formDescription) { body.description = this.formDescription; }
        if (active) { body.isDefault = this.formIsDefault; }
        // Tuning fields: send null to clear, omit to leave unchanged on update
        body.model = this.formModel.trim() || null;
        body.maxTokens = this.formMaxTokens === "" ? null : Number(this.formMaxTokens,);
        body.temperature = this.formTemperature === "" ? null : Number(this.formTemperature,);

        const res = await apiFetch(url, {
          method,
          headers: { "Content-Type": "application/json", Accept: "application/json", },
          body: jsonBody(body,),
        },);

        if (res.ok) {
          ui.showPersonaForm = false;
          ui.activePersona = null;
          this.formName = "";
          this.formTitle = "";
          this.formDescription = "";
          this.formIsDefault = false;
          this.formModel = "";
          this.formMaxTokens = "";
          this.formTemperature = "";
          await this.loadPersonas();
        } else {
          showToast("error", t("toasts.failedSave",),);
        }
      } catch (error) {
        log.warn("savePersona failed", { error: String(error,), },);
        showToast("error", getThrownErrorMessage(error, t("toasts.failedSave",),),);
      }

      this.saving = false;
    },

    /**
     * @param {string} id
     * @returns {Promise<void>}
     */
    async deletePersona(id: string,) {
      if (!confirm(t("personas.confirmDelete",),)) { return; }
      try {
        const res = await apiFetch(`/api/v1/personas/${id}`, { method: "DELETE", },);
        if (res.ok) {
          const out: PersonaItem[] = [];
          for (const p of this.personas) { if (p.id !== id) { out.push(p,); } }
          this.personas = out;
          this.filterList();
        } else {
          showToast("error", t("toasts.failedDelete",),);
        }
      } catch (error) {
        log.warn("deletePersona failed", { error: String(error,), },);
        showToast("error", getThrownErrorMessage(error, t("toasts.failedDelete",),),);
      }
    },

    /**
     * @returns {void}
     */
    onDefaultChange() {
      // handled on save
    },

    autoResize(el: HTMLTextAreaElement,) {
      autoResizeImpl(el,);
    },
  };
};
