// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** World Items mixin — item CRUD for a world's edit page, mirroring the
 * `worldLocations` mixin. CRUDs /api/v1/worlds/:worldId/items. */
import { safeResponseJson, } from "../../utils";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";
import { worldItemsBulk, type WorldItemsBulkState, } from "./world-items-bulk";
import { worldItemsGenerate, type WorldItemsGenerateState, } from "./world-items-generate";
import { worldItemsInstances, type WorldItemsInstancesState, } from "./world-items-instances";
import { worldItemsReview, type WorldItemsReviewState, } from "./world-items-review";
import type { WorldEditState, } from "./world-types";

const log = rootLog.child({ module: "world-items", },);

/** Loader sequence tokens so a stale response can never clobber newer state. */
type WorldItemsLoadTokens = {
  _itemsLoadToken: number;
  _instancesLoadToken: number;
  itemsError: string;
};

export const worldItems:
  & Partial<WorldEditState>
  & WorldItemsGenerateState
  & WorldItemsInstancesState
  & WorldItemsLoadTokens
  & WorldItemsBulkState
  & WorldItemsReviewState
  & ThisType<
    & WorldEditState
    & WorldItemsGenerateState
    & WorldItemsInstancesState
    & WorldItemsLoadTokens
    & WorldItemsBulkState
    & WorldItemsReviewState
  > = {
    ...worldItemsBulk,
    ...worldItemsGenerate,
    ...worldItemsInstances,
    ...worldItemsReview,
    _itemsLoadToken: 0,
    itemsError: "",
    items: [],
    itemsLoaded: false,
    loadingItems: false,
    showAddForm: false,
    newItemName: "",
    newItemDesc: "",
    newItemCategory: "other",
    newItemRarity: "common",
    newItemValue: "0",
    newItemWeight: "0",
    expandedItem: "",
    editItemName: "",
    editItemDesc: "",
    editItemCategory: "other",
    editItemRarity: "common",
    editItemValue: "0",
    editItemWeight: "0",

    locName(locId: string | null,): string {
      if (!locId) { return "—"; }
      const loc = this.locations.find((l,) => l.id === locId);
      return loc ? loc.name : "(unknown)";
    },

    async loadItems() {
      const worldId = this.worldId;
      const token = ++this._itemsLoadToken;
      // A newer load (or a world switch) supersedes this request's results.
      const stale = () => token !== this._itemsLoadToken || this.worldId !== worldId;
      this.loadingItems = true;
      this.itemsLoaded = false;
      this.itemsError = "";
      try {
        const res = await apiFetch(`/api/v1/worlds/${worldId}/items`, {
          headers: { Accept: "application/json", },
        },);

        if (stale()) { return; }
        if (res.ok) {
          const data = await safeResponseJson(res,) as any;
          if (stale()) { return; }
          if (data === null) { throw new Error("Malformed JSON response",); }
          this.items = Array.from(data.data || [], (it: Record<string, unknown>,) => ({
            id: it.id as string,
            name: it.name as string,
            description: (it.description as string | null) ?? null,
            category: (it.category as string) ?? "other",
            rarity: (it.rarity as string) ?? "common",
            value: Number(it.value,) || 0,
            weight: Number(it.weight,) || 0,
            stackable: Boolean(it.stackable,),
            max_stack: Number(it.max_stack,) || 1,
            properties: (it.properties as Record<string, unknown> | null) ?? null,
          }),);

          this.itemsLoaded = true;
        } else {
          this.itemsError = t("errors.loadFailed",);
        }
      } catch (error) {
        if (stale()) { return; }
        const status = (error as { status?: number }).status;
        log.warn("loadItems failed", { error: String(error,), },);
        this.itemsError = typeof status === "number" && error instanceof Error && error.message
          ? error.message
          : t("errors.loadFailed",);
      }

      if (stale()) { return; }
      this.loadingItems = false;
    },

    async addItem() {
      if (!this.newItemName.trim()) { return; }
      try {
        const res = await apiFetch(`/api/v1/worlds/${this.worldId}/items`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            name: this.newItemName.trim(),
            description: this.newItemDesc.trim(),
            category: this.newItemCategory,
            rarity: this.newItemRarity,
            value: Number(this.newItemValue,) || 0,
            weight: Number(this.newItemWeight,) || 0,
          },),
        },);

        if (res.ok) {
          this.newItemName = "";
          this.newItemDesc = "";
          this.newItemCategory = "other";
          this.newItemRarity = "common";
          this.newItemValue = "0";
          this.newItemWeight = "0";
          showToast("success", t("toasts.itemCreated",),);
          await this.loadItems();
        } else {
          const err = await safeResponseJson(res,) as any;
          if (err === null) { throw new Error("Malformed JSON response",); }
          showToast("error", err.error || err.message || t("toasts.failedCreateItem",),);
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

    expandItem(itemId: string,) {
      if (this.expandedItem === itemId) {
        this.expandedItem = "";
        return;
      }

      this.expandedItem = itemId;
      const item = this.items.find((it,) => it.id === itemId);
      if (item) {
        this.editItemName = item.name;
        this.editItemDesc = item.description || "";
        this.editItemCategory = item.category;
        this.editItemRarity = item.rarity;
        this.editItemValue = String(item.value,);
        this.editItemWeight = String(item.weight,);
      }
    },

    async saveItem(itemId: string,) {
      try {
        const res = await apiFetch(`/api/v1/worlds/${this.worldId}/items/${itemId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            name: this.editItemName.trim(),
            description: this.editItemDesc.trim(),
            category: this.editItemCategory,
            rarity: this.editItemRarity,
            value: Number(this.editItemValue,) || 0,
            weight: Number(this.editItemWeight,) || 0,
          },),
        },);

        if (res.ok) {
          await this.loadItems();
          this.expandedItem = "";
          showToast("success", t("toasts.itemUpdated",),);
        } else {
          const err = await safeResponseJson(res,) as any;
          if (err === null) { throw new Error("Malformed JSON response",); }
          showToast("error", err.message || err.error || t("toasts.failedUpdateItem",),);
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

    async deleteItem(itemId: string,) {
      if (!confirm(t("worlds.deleteItemConfirm",),)) {
        return;
      }

      try {
        const res = await apiFetch(`/api/v1/worlds/${this.worldId}/items/${itemId}`, { method: "DELETE", },);
        if (res.ok) { await this.loadItems(); }
        else {
          showToast("error", t("toasts.failedDeleteItem",),);
        }
      } catch (error) {
        const status = (error as { status?: number }).status;
        showToast(
          "error",
          typeof status === "number" && error instanceof Error && error.message
            ? error.message
            : t("toasts.failedDeleteItem",),
        );
      }
    },
  };
