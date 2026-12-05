// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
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
    this.savingTemplate = true;
    try {
      const { detail, mode, value, } = this.editingTemplate;
      const res = await apiFetch(
        `/api/v1/admin/templates/${this.selectedProfile.id}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ detail, mode, template: value, },),
        },
      );

      if (res.ok) {
        showToast("success", t("toasts.templateSaved",),);
        // Update local state
        if (this.selectedProfile.templates) {
          if (!this.selectedProfile.templates[detail]) {
            this.selectedProfile.templates[detail] = {};
          }

          this.selectedProfile.templates[detail][mode] = value;
        }

        this.editingTemplate = null;
        // Refresh list counts
        await this.loadTemplates();
      } else {
        const err = await safeResponseJson(res,) as Record<string, any>;
        if (err === null) {
          throw new Error("Malformed JSON response",);
        }

        showToast("error", err.error || t("toasts.failedSave",),);
      }
    } catch {
      showToast("error", t("toasts.networkError",),);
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
    try {
      const d = this.selectedProfile.defaults;
      const res = await apiFetch(
        `/api/v1/admin/templates/${this.selectedProfile.id}/defaults`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            cfgScale: d.cfgScale,
            steps: d.steps,
            sampler: d.sampler,
            scheduler: d.scheduler,
            maxTokenHint: this.selectedProfile.maxTokenHint,
          },),
        },
      );

      if (res.ok) {
        showToast("success", t("toasts.defaultsSaved",),);
        await this.loadTemplates();
      } else {
        const err = await safeResponseJson(res,) as Record<string, any>;
        if (err === null) {
          throw new Error("Malformed JSON response",);
        }

        showToast("error", err.error || t("toasts.failedSave",),);
      }
    } catch {
      showToast("error", t("toasts.networkError",),);
    }
  },
};
