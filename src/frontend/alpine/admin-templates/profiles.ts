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

let templatesSeq = 0;
let selectedProfileSeq = 0;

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
  selectedProfileId: "",
  selectedProfileError: "",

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
    const seq = ++templatesSeq;
    this.loadingTemplates = true;
    this.templatesError = "";
    try {
      const res = await apiFetch("/api/v1/admin/templates", {
        headers: { Accept: "application/json", },
      },);

      if (seq !== templatesSeq) { return; }

      const data = parseOr(AdminTemplateListResponse, await safeResponseJson(res,), {
        profiles: [],
        defaultProfileId: "sdxl",
        builtinCount: 0,
        customCount: 0,
      },);

      if (seq !== templatesSeq) { return; }

      this.templateProfiles = data.profiles;
      this.defaultProfileId = data.defaultProfileId || "sdxl";
      this.builtinCount = data.builtinCount;
      this.customCount = data.customCount;
    } catch (error) {
      if (seq !== templatesSeq) { return; }
      log.warn("Network error loading templates",);
      this.templatesError = getThrownErrorMessage(error, t("errors.loadFailed",),);
    } finally {
      if (seq === templatesSeq) { this.loadingTemplates = false; }
    }
  },

  // ── Profile selection ───────────────────────────────

  /**
   * @param {string} id
   * @returns {Promise<void>}
   */
  async selectProfile(id: string,) {
    const seq = ++selectedProfileSeq;
    this.selectedProfileId = id;
    this.selectedProfileError = "";
    try {
      const res = await apiFetch(`/api/v1/admin/templates/${id}`, {
        headers: { Accept: "application/json", },
      },);

      if (seq !== selectedProfileSeq) { return; }

      const parsedJson: unknown = await safeResponseJson(res,);
      if (seq !== selectedProfileSeq) { return; }
      if (parsedJson === null) { throw new Error("Malformed JSON response",); }
      this.selectedProfile = parsedJson as any;
    } catch (error) {
      if (seq !== selectedProfileSeq) { return; }
      log.warn(`Failed to load profile ${id}`,);
      this.selectedProfileError = getThrownErrorMessage(error, t("errors.loadFailed",),);
    }
  },

  /**
   * @param {AdminTemplates} this
   * @returns {void}
   */
  clearSelection(this: AdminTemplates,) {
    selectedProfileSeq++;
    this.selectedProfile = null;
    this.selectedProfileId = "";
    this.selectedProfileError = "";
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
