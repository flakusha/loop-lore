// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * VN template manager panel (GM surface).
 *
 * Alpine scope factory backing `src/components/chat/vn-templates-panel.html`:
 * lists, saves (create-or-update), exports and deletes the world's custom VN
 * templates through the template-engine localStorage store. Built-in
 * registries are read-only by design and never appear here.
 */
import {
  deleteTemplate,
  exportTemplate,
  getTemplatesForWorld,
  importTemplate,
  saveTemplate,
  type VnTemplate,
} from "../vn/templates/template-engine";
import { t, } from "./i18n";

/** State of the VN template manager panel. */
export interface VnTemplateManagerState {
  /** World scope of the store; empty string = no world-bound chat. */
  worldId: string;
  /** Custom templates for the world (built-ins excluded). */
  templates: VnTemplate[];
  /** JSON draft shared by the save and export flows. */
  draftJson: string;
  message: string;
  error: string;
  /** Reload the template list from the store. */
  refresh(): void;
  /** Validate the draft JSON and create-or-update it in the store. */
  saveDraft(): void;
  /** Copy a stored template's JSON into the draft textarea. */
  exportTpl(templateId: string,): void;
  /** Delete a stored template. */
  remove(templateId: string,): void;
}

/**
 * Build the Alpine scope for the VN template manager panel.
 * @param worldId World whose custom-template store the panel manages.
 * @returns Panel state with the template list preloaded.
 */
export function vnTemplateManagerFactory(worldId: string,): VnTemplateManagerState {
  return {
    worldId,
    templates: worldId ? getTemplatesForWorld(worldId,) : [],
    draftJson: "",
    message: "",
    error: "",

    refresh() {
      this.templates = this.worldId ? getTemplatesForWorld(this.worldId,) : [];
    },

    saveDraft() {
      this.message = "";

      if (!this.worldId) {
        this.error = t("vn.templates.noWorld",);
        return;
      }

      const template = importTemplate(this.draftJson,);
      if (!template) {
        this.error = t("vn.templates.invalidJson",);
        return;
      }

      if (template.worldId !== this.worldId) {
        this.error = t("vn.templates.worldMismatch", { worldId: template.worldId, },);
        return;
      }

      saveTemplate(template,);
      this.error = "";
      this.message = t("vn.templates.saved", { name: template.name, version: template.version + 1, },);
      this.refresh();
    },

    exportTpl(templateId: string,) {
      const template = this.templates.find((candidate,) => candidate.id === templateId);
      if (!template) {
        this.message = "";
        this.error = t("vn.templates.notFound", { templateId, },);
        return;
      }

      this.draftJson = exportTemplate(template,);
      this.error = "";
      this.message = t("vn.templates.exported", { name: template.name, },);
    },

    remove(templateId: string,) {
      if (!this.worldId) { return; }

      deleteTemplate(this.worldId, templateId,);
      this.error = "";
      this.message = t("vn.templates.deleted", { templateId, },);
      this.refresh();
    },
  };
}

(globalThis as Record<string, unknown>).vnTemplateManagerFactory = vnTemplateManagerFactory;
