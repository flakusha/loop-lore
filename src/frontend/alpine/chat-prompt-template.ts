// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { promptSections, type PromptSectionsState, } from "./prompt-sections";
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
