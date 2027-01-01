// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Item review mixin — owner queue for pending item definitions (074) and
 * pending placement requests (075), surfaced in the world-edit Items tab.
 * Mirrors world-items-instances: browser globals `apiFetch`/`showToast`/`confirm`. */
import { safeResponseJson, } from "../../utils";
import { t, } from "./i18n";
import { log as rootLog, } from "./logger";
import type { WorldEditState, } from "./world-types";

const log = rootLog.child({ module: "world-items-review", },);

export interface PendingPlacementRow {
  id: string;
  world_id: string;
  item_id: string;
  kind: "location" | "actor";
  location_id: string | null;
  actor_id: string | null;
  quantity: number;
  hidden: number;
  chat_id: string;
  requested_by_role: "user" | "assistant";
  status: string;
  created_at: string;
  resolved_at: string | null;
}

export interface PendingDefinitionRow {
  id: string;
  name: string;
  description: string | null;
  category: string;
  rarity: string;
}

export interface WorldItemsReviewState {
  _itemReviewToken: number;
  pendingPlacements: PendingPlacementRow[];
  pendingDefinitions: PendingDefinitionRow[];
  loadingPendingReview: boolean;
  pendingReviewError: string;
  resolvingPlacementId: string;
  resolvingDefinitionId: string;
  pendingItemName(itemId: string,): string;
  loadItemReview(): Promise<void>;
  approvePlacement(id: string,): Promise<void>;
  rejectPlacement(id: string,): Promise<void>;
  approveDefinition(id: string,): Promise<void>;
  rejectDefinition(id: string,): Promise<void>;
}

/** Read a non-2xx response's server message for the toast. */
async function errorMessageFromResponse(res: Response,): Promise<string> {
  const err = await safeResponseJson(res,) as { error?: string; message?: string } | null;
  return err?.error || err?.message || t("toasts.failed",);
}

export const worldItemsReview:
  & WorldItemsReviewState
  & ThisType<WorldEditState & WorldItemsReviewState> = {
    _itemReviewToken: 0,
    pendingPlacements: [],
    pendingDefinitions: [],
    loadingPendingReview: false,
    pendingReviewError: "",
    resolvingPlacementId: "",
    resolvingDefinitionId: "",

    pendingItemName(itemId: string,) {
      const item = this.items.find((it,) => it.id === itemId);
      return item ? item.name : itemId;
    },

    async loadItemReview() {
      const worldId = this.worldId;
      if (!worldId) { return; }
      const token = ++this._itemReviewToken;
      const stale = () => token !== this._itemReviewToken || this.worldId !== worldId;
      this.loadingPendingReview = true;
      this.pendingReviewError = "";
      try {
        const placementsRes = await apiFetch(`/api/v1/worlds/${worldId}/item-placement-requests/pending`, {
          headers: { Accept: "application/json", },
        },);

        const definitionsRes = await apiFetch(`/api/v1/worlds/${worldId}/items/pending`, {
          headers: { Accept: "application/json", },
        },);

        if (stale()) { return; }

        if (placementsRes.ok) {
          const data = await safeResponseJson(placementsRes,) as { data?: Record<string, unknown>[] } | null;
          if (data === null) { throw new Error("Malformed JSON response",); }
          this.pendingPlacements = Array.from(data.data || [], (p,) => ({
            id: String(p.id,),
            world_id: String(p.world_id,),
            item_id: String(p.item_id,),
            kind: (p.kind === "actor" ? "actor" : "location") as "location" | "actor",
            location_id: (p.location_id as string | null) ?? null,
            actor_id: (p.actor_id as string | null) ?? null,
            quantity: Number(p.quantity,) || 1,
            hidden: Number(p.hidden,) || 0,
            chat_id: String(p.chat_id,),
            requested_by_role: (p.requested_by_role === "user" ? "user" : "assistant") as "user" | "assistant",
            status: String(p.status,),
            created_at: String(p.created_at,),
            resolved_at: (p.resolved_at as string | null) ?? null,
          }),);
        } else {
          this.pendingReviewError = t("errors.loadFailed",);
        }

        if (definitionsRes.ok) {
          const data = await safeResponseJson(definitionsRes,) as { data?: Record<string, unknown>[] } | null;
          if (data === null) { throw new Error("Malformed JSON response",); }
          this.pendingDefinitions = Array.from(data.data || [], (d,) => ({
            id: String(d.id,),
            name: String(d.name,),
            description: (d.description as string | null) ?? null,
            category: String(d.category ?? "other",),
            rarity: String(d.rarity ?? "common",),
          }),);
        } else {
          this.pendingReviewError = t("errors.loadFailed",);
        }
      } catch (error) {
        if (stale()) { return; }
        log.warn("loadItemReview failed", { error: String(error,), },);
        this.pendingReviewError = t("errors.loadFailed",);
      }

      if (stale()) { return; }
      this.loadingPendingReview = false;
    },

    async approvePlacement(id: string,) {
      this.resolvingPlacementId = id;
      try {
        const res = await apiFetch(`/api/v1/worlds/${this.worldId}/item-placement-requests/${id}/approve`, {
          method: "POST",
        },);

        if (res.ok) {
          showToast("success", t("worlds.items.placementApproved",),);
          await this.loadItemReview();
        } else {
          showToast("error", await errorMessageFromResponse(res,),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }

      this.resolvingPlacementId = "";
    },

    async rejectPlacement(id: string,) {
      this.resolvingPlacementId = id;
      try {
        const res = await apiFetch(`/api/v1/worlds/${this.worldId}/item-placement-requests/${id}/reject`, {
          method: "POST",
        },);

        if (res.ok) {
          showToast("success", t("worlds.items.placementRejected",),);
          await this.loadItemReview();
        } else {
          showToast("error", await errorMessageFromResponse(res,),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }

      this.resolvingPlacementId = "";
    },

    async approveDefinition(id: string,) {
      this.resolvingDefinitionId = id;
      try {
        const res = await apiFetch(`/api/v1/worlds/${this.worldId}/items/${id}/approve`, { method: "POST", },);
        if (res.ok) {
          showToast("success", t("worlds.items.definitionApproved",),);
          await this.loadItemReview();
        } else {
          showToast("error", await errorMessageFromResponse(res,),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }

      this.resolvingDefinitionId = "";
    },

    async rejectDefinition(id: string,) {
      if (!confirm(t("worlds.deleteItemConfirm",),)) { return; }
      this.resolvingDefinitionId = id;
      try {
        const res = await apiFetch(`/api/v1/worlds/${this.worldId}/items/${id}`, { method: "DELETE", },);
        if (res.ok) {
          showToast("success", t("worlds.items.definitionRejected",),);
          await this.loadItemReview();
        } else {
          showToast("error", await errorMessageFromResponse(res,),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }

      this.resolvingDefinitionId = "";
    },
  };
