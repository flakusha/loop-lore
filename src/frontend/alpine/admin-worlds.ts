// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../utils";
import { AdminPaginatedEnvelope, AdminWorldRow, } from "../../validation/schemas/responses";
import { clearSelection, reduceSelection, selectAllVisible, } from "./chat-utils/selection";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";
import { parseOr, } from "./validation";

const log = rootLog.child({ module: "admin-worlds", },);

type WorldRow = AdminWorldRow;

/** One ranked row from the per-world item power audit. */
interface ItemPowerScoreRow {
  worldItemId: string;
  itemId: string;
  name: string;
  category: string;
  rarity: string;
  maxStatDelta: number;
  drift: number;
  maxDurability: number;
  score: number;
}

let worldsSeq = 0;

const EMPTY_ADMIN_WORLDS = { data: [], total: 0, page: 1, pageSize: 50, };

export const adminWorlds = {
  worlds: [] as WorldRow[],
  worldPage: 1,
  worldTotal: 0,
  loadingWorlds: false,
  worldsError: "",
  confirmDeleteWorld: "",
  selectedWorldIds: [] as string[],
  _worldSelectionAnchorId: null as string | null,
  bulkDeletingWorlds: false,
  confirmBulkDeleteWorlds: false,
  toggleWorldSelection(id: string, shiftKey = false,) {
    this.confirmBulkDeleteWorlds = false;
    const result = reduceSelection(
      this.selectedWorldIds,
      this._worldSelectionAnchorId,
      this.worlds.map((w,) => w.id),
      shiftKey,
      id,
    );

    this.selectedWorldIds = result.ids;
    this._worldSelectionAnchorId = result.anchor;
  },
  selectAllWorlds() {
    this.confirmBulkDeleteWorlds = false;
    this.selectedWorldIds = selectAllVisible(this.worlds.map((w,) => w.id),);
  },
  clearWorldSelection() {
    this.confirmBulkDeleteWorlds = false;
    this.selectedWorldIds = clearSelection();
    this._worldSelectionAnchorId = null;
  },
  async bulkDeleteWorlds() {
    const ids = [...this.selectedWorldIds,];
    if (ids.length === 0 || this.bulkDeletingWorlds) { return; }
    if (!this.confirmBulkDeleteWorlds) {
      this.confirmBulkDeleteWorlds = true;
      return;
    }

    this.confirmBulkDeleteWorlds = false;
    this.bulkDeletingWorlds = true;
    try {
      const res = await apiFetch("/api/v1/admin/worlds/batch/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ ids, },),
      },);

      const body = res.ok ? await safeResponseJson(res,) as { failed: { id: string }[] } : null;
      if (body === null || !Array.isArray(body.failed,)) {
        showToast("error", t("toasts.failed",),);
        return;
      }

      if (body.failed.length === 0) {
        showToast("success", t("toasts.worldDeleted",),);
        this.clearWorldSelection();
      } else {
        showToast("error", t("toasts.failed",),);
        this.selectedWorldIds = body.failed.map((f,) => f.id);
        this._worldSelectionAnchorId = null;
        this.confirmBulkDeleteWorlds = false;
      }

      await this.loadWorlds();
      await (this as any).loadOverview?.();
    } catch (error) {
      const status = (error as { status?: number }).status;
      showToast(
        "error",
        typeof status === "number" && error instanceof Error && error.message
          ? error.message
          : t("toasts.networkError",),
      );
    } finally {
      this.bulkDeletingWorlds = false;
      this.confirmBulkDeleteWorlds = false;
    }
  },
  worldSearch: "",

  // ── World detail (GET /api/v1/admin/worlds/:id) ──────
  worldDetail: null as (WorldRow & { locationCount?: number }) | null,
  loadingWorldDetail: false,
  worldDetailRequest: 0,

  // ── Item power audit (GET /api/v1/admin/worlds/:id/items/power-audit) ──
  powerAudit: [] as ItemPowerScoreRow[],
  powerAuditWorldId: "",
  loadingPowerAudit: false,
  powerAuditRequest: 0,

  /**
   * @returns {Promise<void>}
   */
  async loadWorlds() {
    const seq = ++worldsSeq;
    this.loadingWorlds = true;
    this.worldsError = "";
    try {
      let url = `/api/v1/admin/worlds?page=${this.worldPage}&pageSize=${(this as any).pageSize}`;
      if (this.worldSearch) { url += `&q=${encodeURIComponent(this.worldSearch,)}`; }
      const res = await apiFetch(url, { headers: { Accept: "application/json", }, },);
      if (seq !== worldsSeq) { return; }
      if (!res.ok) {
        this.worldsError = t("errors.loadFailed",);
        return;
      }

      const data = parseOr(AdminPaginatedEnvelope(AdminWorldRow,), await safeResponseJson(res,), EMPTY_ADMIN_WORLDS,);
      if (seq !== worldsSeq) { return; }
      this.worlds = data.data;
      this.worldTotal = data.total;
    } catch (error) {
      if (seq !== worldsSeq) { return; }
      const status = (error as { status?: number }).status;
      log.warn("Network error loading worlds",);
      this.worldsError = typeof status === "number" && error instanceof Error && error.message
        ? error.message
        : t("errors.loadFailed",);
    } finally {
      if (seq === worldsSeq) { this.loadingWorlds = false; }
    }
  },
  get worldPages(): number {
    return Math.max(1, Math.ceil(this.worldTotal / (this as any).pageSize,),);
  },
  /**
   * @param {number} p
   * @returns {Promise<void>}
   */
  async goWorldsPage(p: number,) {
    this.worldPage = p;
    this.clearWorldSelection();
    await this.loadWorlds();
  },
  /**
   * @param {string} worldId
   * @returns {Promise<void>}
   */
  async deleteWorld(worldId: string,) {
    if (this.confirmDeleteWorld !== worldId) { return; }
    try {
      const res = await apiFetch(`/api/v1/admin/worlds/${worldId}`, { method: "DELETE", },);
      if (res.ok) {
        showToast("success", t("toasts.worldDeleted",),);
        this.confirmDeleteWorld = "";
        await this.loadWorlds();
        await (this as any).loadOverview();
      } else {
        const err = await safeResponseJson(res,) as any;
        if (err === null) { throw new Error("Malformed JSON response",); }
        showToast("error", err.error || t("toasts.failed",),);
      }
    } catch (error) {
      const status = (error as { status?: number }).status;
      showToast(
        "error",
        typeof status === "number" && error instanceof Error && error.message
          ? error.message
          : t("toasts.networkError",),
      );
    }
  },
  /**
   * @returns {void}
   */
  searchWorlds() {
    this.worldPage = 1;
    this.clearWorldSelection();
    this.loadWorlds();
  },
  /**
   * @returns {void}
   */
  clearWorldFilters() {
    this.worldSearch = "";
    this.worldPage = 1;
    this.clearWorldSelection();
    this.loadWorlds();
  },

  /**
   * Load a single world (GET /api/v1/admin/worlds/:id) into `worldDetail`.
   * @param {string} worldId
   * @returns {Promise<void>}
   */
  async viewWorld(worldId: string,) {
    const request = ++this.worldDetailRequest;
    this.loadingWorldDetail = true;
    // Tear down the x-if detail subtree first so inner x-data bindings
    // (including the world license panel's worldId) reinitialize for the new world.
    this.worldDetail = null;
    this.powerAudit = [];
    this.powerAuditWorldId = "";
    try {
      const res = await apiFetch(`/api/v1/admin/worlds/${worldId}`, {
        headers: { Accept: "application/json", },
      },);

      if (request !== this.worldDetailRequest) { return; }

      if (res.ok) {
        const parsed = await safeResponseJson(res,) as any;
        if (parsed === null) { throw new Error("Malformed JSON response",); }
        if (request !== this.worldDetailRequest) { return; }
        this.worldDetail = parsed;
      } else {
        const err = await safeResponseJson(res,) as any;
        if (err === null) { throw new Error("Malformed JSON response",); }
        if (request !== this.worldDetailRequest) { return; }
        showToast("error", err.error || err.message || t("toasts.failed",),);
      }
    } catch (error) {
      if (request === this.worldDetailRequest) {
        const status = (error as { status?: number }).status;
        showToast(
          "error",
          typeof status === "number" && error instanceof Error && error.message
            ? error.message
            : t("toasts.networkError",),
        );
      }
    } finally {
      if (request === this.worldDetailRequest) { this.loadingWorldDetail = false; }
    }
  },
  /**
   * @returns {void}
   */
  closeWorldDetail() {
    this.worldDetailRequest += 1;
    this.loadingWorldDetail = false;
    this.worldDetail = null;
    this.powerAuditRequest += 1;
    this.loadingPowerAudit = false;
    this.powerAudit = [];
    this.powerAuditWorldId = "";
  },

  /**
   * Load the per-world item power audit (GET …/items/power-audit).
   * @param {string} worldId
   * @returns {Promise<void>}
   */
  async loadPowerAudit(worldId: string,) {
    const request = ++this.powerAuditRequest;
    this.loadingPowerAudit = true;
    this.powerAuditWorldId = worldId;
    try {
      const res = await apiFetch(
        `/api/v1/admin/worlds/${worldId}/items/power-audit`,
        { headers: { Accept: "application/json", }, },
      );

      if (request !== this.powerAuditRequest) { return; }

      if (res.ok) {
        const data = await safeResponseJson(res,) as any;
        if (request !== this.powerAuditRequest) { return; }
        if (data === null) { throw new Error("Malformed JSON response",); }
        this.powerAudit = Array.isArray(data?.items,) ? data.items : [];
      } else {
        const err = await safeResponseJson(res,) as any;
        if (err === null) { throw new Error("Malformed JSON response",); }
        if (request !== this.powerAuditRequest) { return; }
        showToast("error", err.error || err.message || t("toasts.failed",),);
      }
    } catch (error) {
      if (request !== this.powerAuditRequest) { return; }
      const status = (error as { status?: number }).status;
      showToast(
        "error",
        typeof status === "number" && error instanceof Error && error.message
          ? error.message
          : t("toasts.networkError",),
      );
    } finally {
      if (request === this.powerAuditRequest) { this.loadingPowerAudit = false; }
    }
  },
};
