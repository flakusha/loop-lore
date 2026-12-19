// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { promptSections, type PromptSectionsState, } from "./prompt-sections";
import { enhanceText, } from "./text-enhance";
import type { ChatState, PromptTemplateInfo, } from "./types";

/**
 * Prompt template preview + per-chat override. Composed into the chat store.
 *
 * The GET /prompt-template endpoint returns the resolved system prompt (purpose
 * + source) plus the chat's current `override`. The override is editable
 * per-chat in the settings modal: setting it makes prompt assembly use it
 * instead of the character/world-setup/registry default; clearing restores the
 * default resolution (PUT with `promptOverride: null`).
 */
export const chatPromptTemplate: Partial<ChatState> & PromptSectionsState & ThisType<ChatState & PromptSectionsState> =
  {
    ...promptSections,
    _promptTemplate: null as PromptTemplateInfo | null,
    _promptLoading: false,
    _promptExpanded: false,
    _promptOverrideDraft: "",
    _promptOverrideSaving: false,
    _promptOverrideImproving: false,
    _promptTemplateIdDraft: "",
    _promptTemplateIdOptions: [] as { id: string; name: string }[],
    _promptTemplateIdSaving: false,
    _authorNoteDraft: "",
    _authorNoteSaving: false,

    /**
     * @returns {Promise<void>}
     */
    async loadPromptTemplate() {
      const chatId = this.activeChat;
      if (!chatId) { return; }
      this._promptLoading = true;
      this._promptTemplate = null;
      try {
        const res = await apiFetch(`/api/v1/chats/${chatId}/prompt-template`,);
        if (res.ok) {
          const info = (await safeResponseJson(res,)) as PromptTemplateInfo;
          if (info === null) {
            throw new Error("Malformed JSON response",);
          }

          // Stale-response guard: the user switched chats while this fetch was in flight.
          if (this.activeChat !== chatId) { return; }
          this._promptTemplate = info;
          this._promptOverrideDraft = info.override ?? "";
          this._promptTemplateIdDraft = info.promptTemplateId ?? "";
          this._authorNoteDraft = info.authorNoteOverride ?? "";
        }
      } catch {
        /* non-critical */
      } finally {
        if (this.activeChat === chatId) { this._promptLoading = false; }
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async savePromptOverride() {
      if (!this.activeChat || this._promptOverrideSaving) { return; }
      const next = this._promptOverrideDraft.trim();
      this._promptOverrideSaving = true;
      try {
        const res = await apiFetch(`/api/v1/chats/${this.activeChat}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ promptOverride: next || null, },),
        },);

        if (res.ok) {
          await this.loadPromptTemplate();
          await this.loadPromptSections();
          this.$dispatch?.("show-toast", {
            type: "success",
            message: next ? "Prompt override saved" : "Prompt override cleared",
          },);
        } else {
          this.$dispatch?.("show-toast", { type: "error", message: "Failed to save prompt override", },);
        }
      } catch {
        this.$dispatch?.("show-toast", { type: "error", message: "Failed to save prompt override", },);
      } finally {
        this._promptOverrideSaving = false;
      }
    },

    /**
     * Load the LLM templates the chat may bind to (owner-visible list).
     * @returns {Promise<void>}
     */
    async loadPromptTemplateOptions() {
      try {
        const res = await apiFetch(`/api/v1/templates?modality=llm`,);
        if (!res.ok) { return; }
        const data = (await safeResponseJson(res,)) as
          | { templates?: { id: string; name: string; modality: string }[] }
          | null;

        if (!data?.templates) { return; }
        this._promptTemplateIdOptions = data.templates
          .filter((entry,) => entry.modality === "llm")
          .map((entry,) => ({ id: entry.id, name: entry.name, }));
      } catch {
        /* non-critical */
      }
    },

    /**
     * Persist the per-chat prompt-template binding (PUT promptTemplateId);
     * `clear` unbinds it so default resolution applies.
     * @param {boolean} [clear]
     * @returns {Promise<void>}
     */
    async savePromptTemplateId(clear = false,) {
      if (!this.activeChat || this._promptTemplateIdSaving) { return; }
      const next = clear ? null : this._promptTemplateIdDraft || null;
      this._promptTemplateIdSaving = true;
      try {
        const res = await apiFetch(`/api/v1/chats/${this.activeChat}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ promptTemplateId: next, },),
        },);

        if (res.ok) {
          await this.loadPromptTemplate();
          await this.loadPromptSections();
          this.$dispatch?.("show-toast", {
            type: "success",
            message: next ? "Prompt template bound" : "Prompt template unbound",
          },);
        } else {
          this.$dispatch?.("show-toast", { type: "error", message: "Failed to save prompt template", },);
        }
      } catch {
        this.$dispatch?.("show-toast", { type: "error", message: "Failed to save prompt template", },);
      } finally {
        this._promptTemplateIdSaving = false;
      }
    },

    /**
     * Rewrite the per-chat override draft through the shared prompt-improvement
     * service (`/improve`): the textarea keeps the result for review, and the
     * user still saves explicitly.
     * @returns {Promise<void>}
     */
    async improvePromptOverride() {
      const text = this._promptOverrideDraft.trim();
      if (!text || this._promptOverrideImproving) { return; }
      this._promptOverrideImproving = true;
      try {
        const improved = await enhanceText({ text, level: "style-chat", chatId: this.activeChat ?? undefined, }, {
          onServerFailure: (failure,) => {
            const message = failure.injectionBlocked
              ? t("toasts.promptInjectionBlocked",)
              : failure.message ?? t("toasts.promptImproveFailed",);

            this.$dispatch?.("show-toast", { type: "error", message, },);
          },
        },);

        if (!improved) { return; }
        this._promptOverrideDraft = improved;
        this.$dispatch?.("show-toast", { type: "success", message: t("toasts.promptImproved",), },);
      } catch {
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.promptImproveFailed",), },);
      } finally {
        this._promptOverrideImproving = false;
      }
    },

    /**
     * Persist the per-chat Author's Note (PUT authorNote); an empty draft clears
     * it so the actor's post-history instructions apply again.
     * @returns {Promise<void>}
     */
    async saveAuthorNote() {
      if (!this.activeChat || this._authorNoteSaving) { return; }
      const next = this._authorNoteDraft.trim();
      this._authorNoteSaving = true;
      try {
        const res = await apiFetch(`/api/v1/chats/${this.activeChat}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ authorNote: next || null, },),
        },);

        if (res.ok) {
          await this.loadPromptTemplate();
          this.$dispatch?.("show-toast", {
            type: "success",
            message: next ? t("toasts.authorNoteSaved",) : t("toasts.authorNoteCleared",),
          },);
        } else {
          this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedSaveAuthorNote",), },);
        }
      } catch {
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedSaveAuthorNote",), },);
      } finally {
        this._authorNoteSaving = false;
      }
    },
  };
