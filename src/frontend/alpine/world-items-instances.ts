// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** World Items instances mixin — placing/loading/destroying item instances
 * for a world's edit page, split out of `world-items.ts`.
 */
import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";
import type { WorldEditState, } from "./world-types";

const log = rootLog.child({ module: "world-items", },);

/** Loader sequence token so a stale response can never clobber newer state. */
export interface WorldItemsInstancesState {
  _instancesLoadToken: number;
  loadInstances(itemId: string,): Promise<void>;
  placeInstance(itemId: string,): Promise<void>;
  destroyInstance(instanceId: string,): Promise<void>;
}

export const worldItemsInstances:
  & WorldItemsInstancesState
  & ThisType<WorldEditState & WorldItemsInstancesState> = {
    _instancesLoadToken: 0,

    async loadInstances(itemId: string,) {
      const token = ++this._instancesLoadToken;
      // A newer instances load supersedes this request's results.
      const stale = () => token !== this._instancesLoadToken;
      this.loadingInstances = true;
      this.instancesLoaded = false;
      this.instancesError = "";
      try {
        const res = await apiFetch(`/api/v1/worlds/${this.worldId}/items/${itemId}/instances`, {
          headers: { Accept: "application/json", },
        },);

        if (stale()) { return; }
        if (res.ok) {
          const raw: unknown = await safeResponseJson(res,) as any;
          if (raw === null) { throw new Error("Malformed JSON response",); }
          let rows: unknown[] = [];
          if (Array.isArray(raw,)) {
            rows = raw;
          } else if (raw && typeof raw === "object" && "data" in raw) {
            const data = (raw as Record<string, unknown>).data;
            rows = Array.isArray(data,) ? data : [];
          }

          this.instances = Array.from(rows, (inst: unknown,) => {
            const rec = (inst && typeof inst === "object" ? inst : {}) as Record<string, unknown>;
            return {
              id: rec.id as string,
              item_id: (rec.item_id as string) ?? itemId,
              location_id: (rec.location_id as string | null) ?? null,
              owner_actor_id: (rec.owner_actor_id as string | null) ?? null,
              quantity: Number(rec.quantity,) || 1,
              visibility: (rec.visibility as string) ?? "visible",
              created_at: (rec.created_at as string) ?? "",
            };
          },);

          this.instancesLoaded = true;
        } else {
          this.instancesError = t("errors.loadFailed",);
        }
      } catch (error) {
        if (stale()) { return; }
        log.warn("loadInstances failed", { error: String(error,), },);
        this.instancesError = getThrownErrorMessage(error, t("errors.loadFailed",),);
      }

      if (stale()) { return; }
      this.loadingInstances = false;
    },

    async placeInstance(itemId: string,) {
      const body: Record<string, unknown> = {
        itemId,
        quantity: Number(this.placeQuantity,) || 1,
      };

      if (this.placeLocationId) { body.locationId = this.placeLocationId; }
      try {
        const res = await apiFetch(`/api/v1/worlds/${this.worldId}/item-instances`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody(body,),
        },);

        if (res.ok) {
          this.placeQuantity = "1";
          this.placeLocationId = "";
          showToast("success", t("toasts.itemPlaced",),);
          await this.loadInstances(itemId,);
        } else {
          const err = await safeResponseJson(res,) as any;
          if (err === null) { throw new Error("Malformed JSON response",); }
          showToast("error", err.error || err.message || t("toasts.failedPlaceItem",),);
        }
      } catch {
        showToast("error", t("toasts.networkError",),);
      }
    },

    async destroyInstance(instanceId: string,) {
      if (!confirm(t("worlds.destroyInstanceConfirm",),)) { return; }
      try {
        const res = await apiFetch(`/api/v1/worlds/${this.worldId}/item-instances/${instanceId}`, {
          method: "DELETE",
        },);

        if (res.ok) { await this.loadInstances(this.expandedItem,); }
        else {
          showToast("error", t("toasts.failedDestroyInstance",),);
        }
      } catch {
        showToast("error", t("toasts.failedDestroyInstance",),);
      }
    },
  };
