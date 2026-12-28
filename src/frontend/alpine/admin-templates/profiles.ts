// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
import { AdminTemplateListResponse, } from "../../../validation/schemas/responses";
import { getThrownErrorMessage, } from "../../fe-fetch";
import { apiFetch, } from "../htmx";
import { t, } from "../i18n";
import { jsonBody, } from "../json";
import { log as rootLog, } from "../logger";
import { parseOr, } from "../validation";
import type { AdminTemplates, NewProfile, ProfileDetail, ProfileSummary, } from "./types";

const log = rootLog.child({ module: "admin-templates", },);

export const profiles = {
  // ── List state ──────────────────────────────────────
  templateProfiles: [] as ProfileSummary[],
  defaultProfileId: "sdxl",
  builtinCount: 0,
  customCount: 0,
  loadingTemplates: false,
  templatesError: "",

  // ── Detail view state ───────────────────────────────
  selectedProfile: null as ProfileDetail | null,

  // ── Create modal state ──────────────────────────────
  showCreateModal: false,
  newProfile: {
    id: "",
    name: "",
    families: "",
    promptFormat: "tags",
    maxTokenHint: 150,
  } as NewProfile,

  // ── Data loading ────────────────────────────────────

  /**
   * @returns {Promise<void>}
   */
  async loadTemplates() {
    this.loadingTemplates = true;
    this.templatesError = "";
    try {
      const res = await apiFetch("/api/v1/admin/templates", {
        headers: { Accept: "application/json", },
      },);

      const data = parseOr(AdminTemplateListResponse, await safeResponseJson(res,), {
        profiles: [],
        defaultProfileId: "sdxl",
        builtinCount: 0,
        customCount: 0,
      },);

      this.templateProfiles = data.profiles;
      this.defaultProfileId = data.defaultProfileId || "sdxl";
      this.builtinCount = data.builtinCount;
      this.customCount = data.customCount;
    } catch (error) {
      log.warn("Network error loading templates",);
      this.templatesError = getThrownErrorMessage(error, t("errors.loadFailed",),);
    } finally {
      this.loadingTemplates = false;
    }
  },

  // ── Profile selection ───────────────────────────────

  /**
   * @param {string} id
   * @returns {Promise<void>}
   */
  async selectProfile(id: string,) {
    try {
      const res = await apiFetch(`/api/v1/admin/templates/${id}`, {
        headers: { Accept: "application/json", },
      },);

      if (res.ok) {
        const parsedJson: unknown = await safeResponseJson(res,);
        if (parsedJson === null) { throw new Error("Malformed JSON response",); }
        this.selectedProfile = parsedJson as any;
      }
    } catch {
      log.warn(`Failed to load profile ${id}`,);
    }
  },

  /**
   * @param {AdminTemplates} this
   * @returns {void}
   */
  clearSelection(this: AdminTemplates,) {
    this.selectedProfile = null;
    this.editingTemplate = null;
  },

  // ── Delete profile ──────────────────────────────────

  /**
   * @param {string} id
   * @returns {Promise<void>}
   */
  async deleteProfile(id: string,) {
    try {
      await apiFetch(`/api/v1/admin/templates/${id}`, {
        method: "DELETE",
      },);

      showToast("success", t("toasts.profileDeleted",),);
      await this.loadTemplates();
    } catch (error) {
      showToast("error", getThrownErrorMessage(error, t("toasts.failedDelete",),),);
    }
  },

  // ── Create profile ──────────────────────────────────

  /**
   * @returns {Promise<void>}
   */
  async createProfile() {
    const np = this.newProfile;
    if (!np.id || !np.name) { return; }
    try {
      const families: string[] = [];
      for (const s of np.families.split(",",)) {
        const trimmed = s.trim();
        if (trimmed) { families.push(trimmed,); }
      }

      await apiFetch("/api/v1/admin/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({
          id: np.id,
          name: np.name,
          families,
          promptFormat: np.promptFormat,
          maxTokenHint: np.maxTokenHint,
        },),
      },);

      showToast("success", t("toasts.profileCreated",),);
      this.showCreateModal = false;
      this.newProfile = {
        id: "",
        name: "",
        families: "",
        promptFormat: "tags",
        maxTokenHint: 150,
      };

      await this.loadTemplates();
    } catch (error) {
      showToast("error", getThrownErrorMessage(error, t("toasts.failedCreate",),),);
    }
  },
};
