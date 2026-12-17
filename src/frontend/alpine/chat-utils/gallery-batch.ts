// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Gallery batch operations (selection + server-zip download + batch delete) —
 * split from `gallery.ts` so each file stays under the 250L gate. Spread into
 * `chatUtilsGallery`; methods run with the chat state as `this`.
 */
import { safeResponseJson, } from "../../../utils";
import { t, } from "../i18n";
import { jsonBody, } from "../json";
import type { ChatState, } from "../types";

/** Max selected assets one bulk tag operation may touch. */
const GALLERY_BULK_TAG_LIMIT = 20;
export type ChatUtilsGalleryBatch = Partial<ChatState> & ThisType<ChatState>;

export const chatUtilsGalleryBatch: ChatUtilsGalleryBatch = {
  /**
   * Toggle one gallery asset for batch operations. With `shiftKey` and a
   * prior anchor click, range-select every loaded asset between the anchor
   * and this one instead of toggling.
   * @param assetId
   * @param shiftKey
   */
  toggleGalleryAssetSelection(assetId: string, shiftKey = false,): void {
    if (!assetId) { return; }
    const selected = new Set(this.selectedAssetIds,);

    if (shiftKey && this._gallerySelectionAnchorId) {
      const ids = this.galleryAssets.map((a,) => a.id);
      const from = ids.indexOf(this._gallerySelectionAnchorId,);
      const to = ids.indexOf(assetId,);
      if (from !== -1 && to !== -1) {
        const [start, end,] = from <= to ? [from, to,] : [to, from,];
        for (let i = start; i <= end; i++) {
          const id = ids[i];
          if (id) { selected.add(id,); }
        }

        this.selectedAssetIds = [...selected,];
        return;
      }
    }

    if (selected.has(assetId,)) {
      selected.delete(assetId,);
    } else {
      selected.add(assetId,);
    }

    this._gallerySelectionAnchorId = assetId;
    this.selectedAssetIds = [...selected,];
  },

  /** Select every asset currently loaded in the gallery sidebar. */
  selectAllVisibleGalleryAssets(): void {
    const selected = new Set(this.selectedAssetIds,);
    for (const asset of this.galleryAssets) {
      if (asset.id) { selected.add(asset.id,); }
    }

    this.selectedAssetIds = [...selected,];
  },

  /** Drop the whole gallery selection and the shift-click anchor. */
  clearGalleryAssetSelection(): void {
    this.selectedAssetIds = [];
    this._gallerySelectionAnchorId = null;
  },

  /**
   * Download the selected assets as one server-built zip. The server omits
   * inaccessible/NSFW-restricted/encrypted assets; an empty selection
   * surfaces as an error toast.
   */
  async downloadSelectedAssets() {
    const ids = this.selectedAssetIds;
    if (ids.length === 0) { return; }
    try {
      const res = await apiFetch("/api/v1/assets/batch-download", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ ids, },),
      },);

      if (res.ok) {
        const blob = await res.blob();
        const url = URL.createObjectURL(blob,);
        const a = document.createElement("a",);
        a.href = url;
        a.download = "assets-batch.zip";
        a.click();
        URL.revokeObjectURL(url,);
        this.$dispatch?.("show-toast", {
          type: "success",
          message: t("toasts.galleryBatchDownloaded", { count: ids.length, },),
        },);
      } else {
        const err = (await safeResponseJson(res,) ?? ({ error: undefined, })) as { error?: string };
        this.$dispatch?.("show-toast", {
          type: "error",
          message: err.error || t("toasts.galleryBatchDownloadFailed",),
        },);
      }
    } catch {
      this.$dispatch?.("show-toast", {
        type: "error",
        message: t("toasts.galleryBatchNetworkError",),
      },);
    }
  },

  /**
   * Delete the selected assets; the server deletes only caller-owned rows
   * and reports what was actually removed, then the sidebar refreshes.
   */
  async deleteSelectedAssets() {
    const ids = this.selectedAssetIds;
    if (ids.length === 0) { return; }
    try {
      const res = await apiFetch("/api/v1/assets/batch-delete", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ ids, },),
      },);

      if (res.ok) {
        const data = await safeResponseJson(res,) as { deleted?: string[] };
        if (data === null) { throw new Error("Malformed JSON response",); }
        this.$dispatch?.("show-toast", {
          type: "success",
          message: t("toasts.galleryBatchDeleted", { count: data.deleted?.length ?? 0, },),
        },);

        this.clearGalleryAssetSelection();
        await this.loadGalleryAssets();
      } else {
        const err = (await safeResponseJson(res,) ?? ({ error: undefined, })) as { error?: string };
        this.$dispatch?.("show-toast", {
          type: "error",
          message: err.error || t("toasts.galleryBatchDeleteFailed",),
        },);
      }
    } catch {
      this.$dispatch?.("show-toast", {
        type: "error",
        message: t("toasts.galleryBatchNetworkError",),
      },);
    }
  },

  /**
   * Add or remove one user-scoped tag across the selected assets, one
   * request per asset (no batch-tag endpoint). The server is authoritative
   * per asset, so a partial result is reported, never claimed as rolled back.
   * @param action - "add" or "remove"
   */
  async applyGalleryBulkTag(action: "add" | "remove",) {
    const tag = this.galleryBulkTag.trim();
    const ids = this.selectedAssetIds;
    if (!tag || ids.length === 0 || this.galleryBulkTagBusy) { return; }
    if (ids.length > GALLERY_BULK_TAG_LIMIT) {
      this.$dispatch?.("show-toast", {
        type: "error",
        message: t("toasts.galleryBulkTagTooMany", { limit: GALLERY_BULK_TAG_LIMIT, },),
      },);

      return;
    }

    this.galleryBulkTagBusy = true;
    let succeeded = 0;
    let failed = 0;
    try {
      for (const id of ids) {
        if (await tagOneAsset(id, tag, action,)) { succeeded += 1; }
        else { failed += 1; }
      }

      this.$dispatch?.("show-toast", {
        type: failed === 0 ? "success" : "error",
        message: failed === 0
          ? t(
            action === "add" ? "toasts.galleryBulkTagged" : "toasts.galleryBulkUntagged",
            { tag, count: succeeded, },
          )
          : t("toasts.galleryBulkTagPartial", { tag, succeeded, failed, },),
      },);
    } finally {
      this.galleryBulkTagBusy = false;
    }

    await this.loadGalleryAssets();
  },
};

/** Apply one tag change to one asset; the per-asset server answer wins. */
async function tagOneAsset(id: string, tag: string, action: "add" | "remove",): Promise<boolean> {
  try {
    const res = await apiFetch(`/api/v1/assets/${encodeURIComponent(id,)}/tags`, {
      method: action === "add" ? "POST" : "DELETE",
      headers: { "Content-Type": "application/json", },
      body: jsonBody({ tag, scope: "user", },),
    },);

    return res.ok;
  } catch {
    return false;
  }
}
