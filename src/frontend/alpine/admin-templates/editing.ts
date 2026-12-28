// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { getThrownErrorMessage, } from "../../fe-fetch";
import { apiFetch, } from "../htmx";
import { t, } from "../i18n";
import { jsonBody, } from "../json";
import type { AdminTemplates, EditingTemplate, } from "./types";

export const editing = {
  // ── Inline edit state ───────────────────────────────
  editingTemplate: null as EditingTemplate | null,
  savingTemplate: false,

  // ── Inline template editing ─────────────────────────

  /**
   * @param {string} detail
   * @param {string} mode
   * @param {string} value
   * @returns {void}
   */
  // eslint-disable-next-line local/options-object-params
  startEditTemplate(detail: string, mode: string, value: string,) {
    this.editingTemplate = { detail, mode, value, };
  },

  /**
   * @returns {void}
   */
  cancelEditTemplate() {
    this.editingTemplate = null;
  },

  /**
   * @param {AdminTemplates} this
   * @returns {Promise<void>}
   */
  async saveTemplate(this: AdminTemplates,) {
    if (!this.editingTemplate || !this.selectedProfile) { return; }
    const profileId = this.selectedProfile.id;
    const edit = this.editingTemplate;
    this.savingTemplate = true;
    try {
      const { detail, mode, value, } = edit;
      await apiFetch(
        `/api/v1/admin/templates/${profileId}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ detail, mode, template: value, },),
        },
      );

      showToast("success", t("toasts.templateSaved",),);
      // Update local state only if the operator is still looking at this profile.
      if (this.selectedProfile?.id === profileId) {
        if (this.selectedProfile.templates) {
          if (!this.selectedProfile.templates[detail]) {
            this.selectedProfile.templates[detail] = {};
          }

          this.selectedProfile.templates[detail][mode] = value;
        }

        if (this.editingTemplate === edit) { this.editingTemplate = null; }
      }

      // Refresh list counts
      await this.loadTemplates();
    } catch (error) {
      showToast("error", getThrownErrorMessage(error, t("toasts.failedSave",),),);
    } finally {
      this.savingTemplate = false;
    }
  },

  // ── Save model defaults ─────────────────────────────

  /**
   * @param {AdminTemplates} this
   * @returns {Promise<void>}
   */
  async saveDefaults(this: AdminTemplates,) {
    if (!this.selectedProfile) { return; }
    const profileId = this.selectedProfile.id;
    const d = this.selectedProfile.defaults;
    const maxTokenHint = this.selectedProfile.maxTokenHint;
    try {
      await apiFetch(
        `/api/v1/admin/templates/${profileId}/defaults`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            cfgScale: d.cfgScale,
            steps: d.steps,
            sampler: d.sampler,
            scheduler: d.scheduler,
            maxTokenHint,
          },),
        },
      );

      showToast("success", t("toasts.defaultsSaved",),);
      await this.loadTemplates();
    } catch (error) {
      showToast("error", getThrownErrorMessage(error, t("toasts.failedSave",),),);
    }
  },
};
