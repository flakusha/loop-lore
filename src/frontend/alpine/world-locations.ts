// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { filterCards, } from "../pages/shared";
import { clearSelection, reduceSelection, selectAllVisible, } from "./chat-utils/selection";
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
  locationsError: "",
  _locationsLoadToken: 0,
  selectedLocationIds: [] as string[],
  selectionAnchor: null as string | null,
  confirmBulkDeleteLocations: false,
  bulkDeleting: false,
  bulkReparenting: false,
  reparentTargetId: "",

  /**
   * @returns {Promise<void>}
   */
  async loadLocations() {
    const worldId = this.worldId;
    if (!worldId) { return; }
    const token = ++this._locationsLoadToken;
    // A newer load (or a world switch) supersedes this request's results.
    const stale = () => token !== this._locationsLoadToken || this.worldId !== worldId;

    this.loadingLocations = true;
    this.locationsLoaded = false;
    this.locationsError = "";
    try {
      const data = await fetchWorldJson<{
        data?: Array<{
          id: string;
          name: string;
          description: string | null;
          parent_location_id: string | null;
          connections?: unknown[];
        }>;
      }>(worldId, "/locations",);

      if (stale()) { return; }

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
      } else {
        this.locationsError = t("errors.loadFailed",);
        this.clearLocationSelection();
      }
    } catch (error) {
      if (stale()) { return; }
      log.warn("loadLocations failed", { error: String(error,), },);
      this.locationsError = getThrownErrorMessage(error, t("errors.loadFailed",),);
      this.clearLocationSelection();
    }

    if (stale()) { return; }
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
    const worldId = this.worldId;
    if (!worldId) { return; }
    try {
      await apiFetch(`/api/v1/worlds/${worldId}/locations`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({
          name: this.newLocName,
          description: this.newLocDesc,
          parentLocationId: this.newLocParentId || null,
          connections: this.newLocConnections,
        },),
      },);

      if (this.worldId !== worldId) { return; }

      this.newLocName = "";
      this.newLocDesc = "";
      this.newLocParentId = "";
      this.newLocConnections = [];
      await this.loadLocations();
    } catch (error) {
      if (this.worldId !== worldId) { return; }
      showToast("error", getThrownErrorMessage(error, t("toasts.failedAddLocation",),),);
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
    const worldId = this.worldId;
    if (!worldId) { return; }
    try {
      await apiFetch(`/api/v1/worlds/${worldId}/locations/${locId}`, { method: "DELETE", },);
      if (this.worldId !== worldId) { return; }
      await this.loadLocations();
    } catch (error) {
      if (this.worldId !== worldId) { return; }
      showToast("error", getThrownErrorMessage(error, t("toasts.failedDeleteLocation",),),);
    }
  },

  toggleLocationSelection(locId: string, shiftKey = false,) {
    this.confirmBulkDeleteLocations = false;
    const result = reduceSelection(
      this.selectedLocationIds,
      this.selectionAnchor,
      this.locations.map((l,) => l.id),
      shiftKey,
      locId,
    );

    this.selectedLocationIds = result.ids;
    this.selectionAnchor = result.anchor;
  },
  selectAllLocations() {
    this.confirmBulkDeleteLocations = false;
    this.selectedLocationIds = selectAllVisible(this.locations.map((l,) => l.id),);
  },
  clearLocationSelection() {
    this.confirmBulkDeleteLocations = false;
    this.selectedLocationIds = clearSelection();
    this.selectionAnchor = null;
  },
  async bulkLocationAction(path: string, payload: Record<string, unknown>, successMessage: string,) {
    const worldId = this.worldId;
    if (!worldId) { return; }
    const ids = [...this.selectedLocationIds,];
    if (ids.length === 0) { return; }
    try {
      const res = await apiFetch(`/api/v1/worlds/${worldId}/locations/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ ids, ...payload, },),
      },);

      if (this.worldId !== worldId) { return; }

      const body = await safeResponseJson(res,) as { failed?: { id: string }[] } | null;
      if (this.worldId !== worldId) { return; }
      if (body === null || !Array.isArray(body.failed,)) {
        showToast("error", t("toasts.failed",),);
        return;
      }

      if (body.failed.length === 0) {
        showToast("success", successMessage,);
        this.clearLocationSelection();
      } else {
        showToast("error", t("toasts.bulkLocationPartialFailed",),);
        this.selectedLocationIds = body.failed.map((f,) => f.id);
        this.selectionAnchor = null;
      }

      await this.loadLocations();
    } catch (error) {
      if (this.worldId !== worldId) { return; }
      showToast("error", getThrownErrorMessage(error, t("toasts.networkError",),),);
    }
  },
  async bulkDeleteLocations() {
    if (this.selectedLocationIds.length === 0 || this.bulkDeleting) { return; }
    if (!this.confirmBulkDeleteLocations) {
      this.confirmBulkDeleteLocations = true;
      return;
    }

    this.bulkDeleting = true;
    try {
      await this.bulkLocationAction("batch/delete", {}, t("toasts.locationsDeleted",),);
    } finally {
      this.bulkDeleting = false;
      this.confirmBulkDeleteLocations = false;
    }
  },
  async bulkReparentLocations() {
    if (this.selectedLocationIds.length === 0 || this.bulkReparenting) { return; }
    this.bulkReparenting = true;
    try {
      await this.bulkLocationAction(
        "batch/reparent",
        { targetParentId: this.reparentTargetId || null, },
        t("toasts.locationsReparented",),
      );
    } finally {
      this.bulkReparenting = false;
    }
  },
};
