// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { filterCards, } from "../pages/shared";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { locationEditActions, } from "./location-edit-actions";
import { log as rootLog, } from "./logger";
import { fetchWorldJson, } from "./world-fetch";
import type { WorldEditState, } from "./world-types";

const log = rootLog.child({ module: "world-locations", },);

export const worldLocations: Partial<WorldEditState> & ThisType<WorldEditState> = {
  locations: [] as {
    id: string;
    name: string;
    description: string | null;
    parent_location_id: string | null;
  }[],
  loadingLocations: false,
  locationsLoaded: false,
  showAddForm: false,
  newLocName: "",
  newLocDesc: "",
  newLocParentId: "",
  newLocConnections: [] as string[],
  editingLocationId: "",
  expandedLoc: "",
  editLocName: "",
  editLocDesc: "",
  locationSearch: "",

  /**
   * @returns {Promise<void>}
   */
  async loadLocations() {
    this.loadingLocations = true;
    this.locationsLoaded = false;
    try {
      const data = await fetchWorldJson<{
        data?: Array<{
          id: string;
          name: string;
          description: string | null;
          parent_location_id: string | null;
          connections?: unknown[];
        }>;
      }>(this.worldId, "/locations",);

      if (data) {
        this.locations = (data.data ?? []).map((l,) => ({
          id: l.id,
          name: l.name,
          description: l.description,
          parent_location_id: l.parent_location_id,
          connections: l.connections || [],
        }));

        this.locationsLoaded = true;
        const nextTick = (this as unknown as { $nextTick?: (callback: () => void,) => void }).$nextTick;
        if (nextTick) { nextTick(() => this.filterLocations()); }
        else { this.filterLocations(); }
      }
    } catch {
      log.warn("loadLocations failed",);
    }

    this.loadingLocations = false;
  },

  /**
   * @returns {void}
   */
  filterLocations() {
    if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") { return; }
    const query = document.querySelector<HTMLInputElement>("#location-search",)?.value ?? this.locationSearch;
    filterCards({
      containerId: "#location-list",
      cardSelector: ".location-item",
      nameSelector: ".location-name",
      descSelector: ".location-desc",
      query,
      emptyIcon: "🗺️",
      emptyTitle: t("worlds.noLocationsMatchSearch",),
    },);
  },

  /**
   * @returns {Promise<void>}
   */
  async addLocation() {
    if (!this.newLocName.trim()) { return; }
    try {
      const res = await apiFetch(`/api/v1/worlds/${this.worldId}/locations`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({
          name: this.newLocName,
          description: this.newLocDesc,
          parentLocationId: this.newLocParentId || null,
          connections: this.newLocConnections,
        },),
      },);

      if (res.ok) {
        this.newLocName = "";
        this.newLocDesc = "";
        this.newLocParentId = "";
        this.newLocConnections = [];
        await this.loadLocations();
      } else {
        const err = await safeResponseJson(res,) as any;
        if (err === null) { throw new Error("Malformed JSON response",); }
        showToast("error", err.error || t("toasts.failedAddLocation",),);
      }
    } catch {
      showToast("error", t("toasts.networkError",),);
    }
  },

  /**
   * @param {string} locId
   * @returns {void}
   */
  ...locationEditActions,

  /**
   * @param {string} locId
   * @returns {Promise<void>}
   */
  async deleteLocation(locId: string,) {
    if (!confirm(t("worlds.deleteLocationConfirm",),)) { return; }
    try {
      const res = await apiFetch(`/api/v1/worlds/${this.worldId}/locations/${locId}`, { method: "DELETE", },);
      if (res.ok) {
        await this.loadLocations();
      } else {
        const err = await safeResponseJson(res,) as any;
        if (err === null) { throw new Error("Malformed JSON response",); }
        showToast("error", err.error || t("toasts.failedDeleteLocation",),);
      }
    } catch {
      showToast("error", t("toasts.failedDeleteLocation",),);
    }
  },
};
