// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
import type { MediaVariantsState, } from "../chat-actions/media-variants";
import { t, } from "../i18n";
import { jsonBody, } from "../json";
import type { ChatState, GalleryAsset, } from "../types";
import { chatUtilsGalleryBatch, } from "./gallery-batch";

/** Bubble-variant preview state owned by media-variants, reset here. */
type PreviewVariantState = Partial<
  Pick<MediaVariantsState, "_previewImages" | "_previewImageIndex" | "_previewMessageId">
>;

export type ChatUtilsGallery = Partial<ChatState> & PreviewVariantState & ThisType<ChatState & PreviewVariantState>;

export const chatUtilsGallery: ChatUtilsGallery = {
  ...chatUtilsGalleryBatch,

  getMediaStyle(asset: GalleryAsset, totalCount: number,): Record<string, string> {
    const style: Record<string, string> = {};
    // Media sizing follows the chat detailLevel: "Basic" renders media more
    // compactly; "Immersion" and "Detailed" share the default sizing.
    const basic = (this as { detailLevel?: string }).detailLevel === "Basic";
    if (asset.type === "image" && asset.width && asset.height) {
      const ratio = asset.width / asset.height;
      if (totalCount === 1) {
        if (ratio > 1.78) {
          style.width = "100%";
          style.maxHeight = basic ? "240px" : "400px";
        } else if (ratio < 0.56) {
          style.width = basic ? "30%" : "40%";
          style.float = "right";
          style.marginLeft = "12px";
        } else {
          style.width = basic ? "35%" : "50%";
          style.float = "left";
          style.marginRight = "12px";
        }
      } else {
        style.width = totalCount === 2 ? "calc(50% - 6px)" : "calc(33.33% - 8px)";
        style.aspectRatio = "1";
        style.objectFit = "cover";
      }
    }

    return style;
  },

  /**
   * Open an image asset in a new tab. Audio and video previews are unsupported
   * here and intentionally do not open a window.
   */
  openMediaPreview(asset: GalleryAsset,): void {
    if (asset.type !== "image") { return; }
    window.open(asset.url, "_blank", "noopener,noreferrer",);
  },

  openAssetPreview(
    asset: {
      id: string;
      asset_type?: string;
      filename?: string;
      name?: string;
      mime_type?: string;
      size_bytes?: number;
      width?: number;
      height?: number;
      alt_text?: string;
      visibility?: string;
    },
  ) {
    if (!asset?.id) { return; }
    // Reset stale bubble-variant state: this asset is not part of the
    // previewed message's variant list, so modal stepping must not
    // navigate it (mirrors the clears in closeMediaPreview).
    this._previewImages = null;
    this._previewImageIndex = 0;
    this._previewMessageId = null;
    const url = `/api/v1/assets/${asset.id}/raw`;
    this.previewMediaAsset = {
      id: asset.id,
      filename: asset.filename || asset.name || t("gallery.assetFallback",),
      asset_type: asset.asset_type,
      mime_type: asset.mime_type,
      size_bytes: asset.size_bytes,
      width: asset.width,
      height: asset.height,
      alt_text: asset.alt_text,
      visibility: asset.visibility,
      type: asset.asset_type || "image",
      url,
      caption: asset.alt_text || asset.filename || asset.name,
    };

    // Mirror into the global preview state so the modal's copy/download
    // actions (which read __previewAsset) act on THIS asset.
    globalThis.__previewAsset = {
      id: asset.id,
      filename: asset.filename || asset.name || t("gallery.assetFallback",),
      mime_type: asset.mime_type,
      size_bytes: asset.size_bytes,
      asset_type: asset.asset_type,
    };
  },

  /** Delete the previewed asset, then close + refresh the sidebar. */
  async deletePreviewAsset() {
    const deleted = await globalThis.deleteAssetPreview?.();
    if (!deleted) { return; }
    this.previewMediaAsset = null;
    this._previewImages = null;
    this._previewImageIndex = 0;
    this._previewMessageId = null;
    await this.loadGalleryAssets();
  },

  async loadGalleryAssets() {
    const activeChat = this.activeChat;
    if (!activeChat) { return; }
    try {
      const url = `/api/v1/assets?entity_type=chat&entity_id=${activeChat}&pageSize=200&page=1`;
      const res = await apiFetch(url,);
      if (res.ok) {
        const data = await safeResponseJson(res,) as any;
        if (data === null) { throw new Error("Malformed JSON response",); }
        this.galleryAssets = data.data || [];
        this.galleryPage = 1;
        this.galleryTotal = data.pagination?.total ?? this.galleryAssets.length;
      } else {
        this.galleryAssets = [];
        this.galleryTotal = 0;
      }
    } catch {
      this.galleryAssets = [];
      this.galleryTotal = 0;
    }

    // The selection belongs to the freshly loaded view — ids from the
    // previous chat/page must not feed the next batch operation.
    this.clearGalleryAssetSelection();
  },

  /** Append the next gallery page; a no-op when everything is loaded. */
  async loadMoreGalleryAssets() {
    const activeChat = this.activeChat;
    if (!activeChat || this.galleryAssets.length >= this.galleryTotal) { return; }
    const next = this.galleryPage + 1;
    try {
      const url = `/api/v1/assets?entity_type=chat&entity_id=${activeChat}&pageSize=200&page=${next}`;
      const res = await apiFetch(url,);
      if (!res.ok) { return; }
      const data = await safeResponseJson(res,) as any;
      if (data === null) { throw new Error("Malformed JSON response",); }
      const known = new Set(this.galleryAssets.map((a,) => a.id),);
      const fresh = (data.data || []).filter((a: { id: string },) => !known.has(a.id,));
      this.galleryAssets = [...this.galleryAssets, ...fresh,];
      this.galleryPage = next;
      this.galleryTotal = data.pagination?.total ?? this.galleryTotal;
    } catch {
      // keep the already-loaded list on network failure
    }
  },

  /**
   * Upload file(s) and link them to the active chat in parallel, then refresh
   * the in-chat gallery list. Errors on individual files are reported via
   * toast but do not cancel sibling uploads.
   * @param event
   */
  async uploadChatAssets(event: Event,) {
    const activeChat = this.activeChat;
    if (!activeChat) {
      this.$dispatch?.(`show-toast`, { type: "warning", message: t("toasts.selectChatFirst",), },);
      return;
    }

    const input = event.target as HTMLInputElement;
    const files = input.files;
    if (!files?.length) { return; }

    const fileList = Array.from(files,);
    await Promise.allSettled(
      fileList.map(async (file,) => {
        const formData = new FormData();
        formData.append("file", file,);
        formData.append("alt_text", file.name,);
        try {
          const res = await apiFetch("/api/v1/assets", { method: "POST", body: formData, },);
          let assetId: string | null = null;
          if (res.ok) {
            const asset = await safeResponseJson(res,) as any;
            if (asset === null) { throw new Error("Malformed JSON response",); }
            assetId = asset.id;
          } else {
            const err = await safeResponseJson(res,) as any;
            if (err === null) { throw new Error("Malformed JSON response",); }
            this.$dispatch?.(`show-toast`, {
              type: "error",
              message: err?.error || t("toasts.failedUpload", { filename: file.name, },),
            },);
          }

          if (assetId) {
            const linkRes = await apiFetch(`/api/v1/assets/${assetId}/links`, {
              method: "POST",
              headers: { "Content-Type": "application/json", },
              body: jsonBody({ entityType: "chat", entityId: activeChat, label: "scene", },),
            },);

            if (linkRes.ok) {
              this.$dispatch?.(`show-toast`, {
                type: "success",
                message: t("toasts.assetUploaded",),
              },);
            } else {
              this.$dispatch?.(`show-toast`, {
                type: "error",
                message: t("toasts.failedUpload", { filename: file.name, },),
              },);
            }
          }
        } catch {
          this.$dispatch?.(`show-toast`, {
            type: "error",
            message: t("toasts.networkErrorUploading", { filename: file.name, },),
          },);
        }
      },),
    );

    input.value = "";
    await this.loadGalleryAssets();
  },

  async loadCharacterInfo() {
    const activeChat = this.activeChat;
    if (!activeChat) { return; }
    this.currentCharacter = null;
    try {
      const res = await apiFetch(`/api/v1/chats/${activeChat}`,);
      if (res.ok) {
        const chat = await safeResponseJson(res,) as any;
        if (chat === null) { throw new Error("Malformed JSON response",); }
        if (chat.character_id) {
          const charRes = await apiFetch(`/api/v1/actors/${chat.character_id}`,);
          if (charRes.ok) {
            const parsed = await safeResponseJson(charRes,) as any;
            if (parsed === null) { throw new Error("Malformed JSON response",); }
            this.currentCharacter = parsed;
          }
        }
      }
    } catch {
      // Silent
    }
  },
};
