// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Item-definition selection and bulk-delete mixin (mirrors worldLocations). */
import { safeResponseJson, } from "../../utils";
import { getThrownErrorMessage, } from "../fe-fetch";
import { clearSelection, reduceSelection, selectAllVisible, } from "./chat-utils/selection";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import type { WorldEditState, } from "./world-types";

/** Item-definition selection and bulk-delete state. */
export type WorldItemsBulkState = {
  selectedItemIds: string[];
  itemSelectionAnchor: string | null;
  confirmBulkDeleteItems: boolean;
  bulkDeletingItems: boolean;
  toggleItemSelection(itemId: string, shiftKey?: boolean,): void;
  selectAllItems(): void;
  clearItemSelection(): void;
  bulkDeleteItems(): Promise<void>;
};

export const worldItemsBulk:
  & WorldItemsBulkState
  & ThisType<WorldEditState & WorldItemsBulkState> = {
    selectedItemIds: [] as string[],
    itemSelectionAnchor: null as string | null,
    confirmBulkDeleteItems: false,
    bulkDeletingItems: false,

    toggleItemSelection(itemId: string, shiftKey = false,) {
      this.confirmBulkDeleteItems = false;
      const result = reduceSelection(
        this.selectedItemIds,
        this.itemSelectionAnchor,
        this.items.map((it,) => it.id),
        shiftKey,
        itemId,
      );

      this.selectedItemIds = result.ids;
      this.itemSelectionAnchor = result.anchor;
    },

    selectAllItems() {
      this.confirmBulkDeleteItems = false;
      this.selectedItemIds = selectAllVisible(this.items.map((it,) => it.id),);
    },

    clearItemSelection() {
      this.confirmBulkDeleteItems = false;
      this.selectedItemIds = clearSelection();
      this.itemSelectionAnchor = null;
    },

    async bulkDeleteItems() {
      if (this.selectedItemIds.length === 0 || this.bulkDeletingItems) { return; }
      if (!this.confirmBulkDeleteItems) {
        this.confirmBulkDeleteItems = true;
        return;
      }

      const worldId = this.worldId;
      if (!worldId) { return; }
      const ids = [...this.selectedItemIds,];
      this.bulkDeletingItems = true;
      try {
        const res = await apiFetch(`/api/v1/worlds/${worldId}/items/batch/delete`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ ids, },),
        },);

        if (this.worldId !== worldId) { return; }
        const body = await safeResponseJson(res,) as { failed?: { id: string }[] } | null;
        if (this.worldId !== worldId) { return; }
        if (body === null || !Array.isArray(body.failed,)) {
          showToast("error", t("toasts.failed",),);
          return;
        }

        if (body.failed.length === 0) {
          showToast("success", t("toasts.itemsDeleted",),);
          this.clearItemSelection();
        } else {
          showToast("error", t("toasts.bulkItemsPartialFailed",),);
          this.selectedItemIds = body.failed.map((f,) => f.id);
          this.itemSelectionAnchor = null;
        }

        await this.loadItems();
      } catch (error) {
        if (this.worldId !== worldId) { return; }
        showToast("error", getThrownErrorMessage(error, t("toasts.networkError",),),);
      } finally {
        this.bulkDeletingItems = false;
        this.confirmBulkDeleteItems = false;
      }
    },
  };
