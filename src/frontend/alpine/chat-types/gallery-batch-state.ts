// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Gallery batch-operations state and methods (multi-select, server-zip
 * download, batch delete) — split from `core.ts` so it stays under its size
 * allow. Implemented by `chat-utils/gallery-batch.ts`.
 */
export interface ChatGalleryBatchState {
  /** Gallery asset ids picked for batch operations. Plain array so Alpine
   *  x-for iterates it directly; UI-only, never persisted server-side. */
  selectedAssetIds: string[];
  /** Last checkbox-toggled asset id — the anchor for shift-click range select. */
  _gallerySelectionAnchorId: string | null;
  /** Tag typed in the batch bar for the add/remove-tag actions. */
  galleryBulkTag: string;
  /** True while a bulk tag operation is in flight (buttons disabled). */
  galleryBulkTagBusy: boolean;

  toggleGalleryAssetSelection(assetId: string, shiftKey?: boolean,): void;
  selectAllVisibleGalleryAssets(): void;
  clearGalleryAssetSelection(): void;
  downloadSelectedAssets(): Promise<void>;
  deleteSelectedAssets(): Promise<void>;
  /** Add or remove one user-scoped tag across the selected assets. */
  applyGalleryBulkTag(action: "add" | "remove",): Promise<void>;
}
