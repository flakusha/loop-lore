// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Image variant navigation for message attachments: one active image per
 * message with prev/next/regenerate, mirrored into the media preview modal.
 *
 * Selection is in-memory for the session: no backend field exists for a
 * per-message pick, and localStorage persistence was dropped by direction.
 */
import type { ChatState, GalleryAsset, MessageAttachment, } from "../types";

/** One chat message as stored in ChatState. */
type ChatMessage = ChatState["messages"][number];
/** Fields the image-variant helpers read from a message. */
export type ImageVariantMessage = Pick<ChatMessage, "id" | "attachments">;

/**
 * Map a message image attachment onto the preview modal asset shape.
 * @param asset - Image attachment
 * @returns The modal asset
 */
function toPreviewAsset(asset: MessageAttachment,): GalleryAsset {
  return {
    id: asset.assetId,
    type: "image",
    url: asset.url,
    filename: asset.filename,
    mime_type: asset.mimeType,
    width: asset.width || undefined,
    height: asset.height || undefined,
    caption: asset.caption || asset.filename,
  };
}

/** Variant viewer state/actions spread into the chat component (via media). */
export interface MediaVariantsState {
  /** Active image variant per message id, for the session. */
  _imageVariantIndex: Record<string, number>;
  /** Last prompt per message id, so regenerate can re-run it this session. */
  _lastImagePrompt: Record<string, string>;
  /** Image attachments backing the media preview when opened from a bubble. */
  _previewImages: MessageAttachment[] | null;
  _previewImageIndex: number;
  _previewMessageId: string | null;
  /** Claim per-component copies of the object-valued state above. */
  initMediaVariants(): void;
  /**
   * Image attachments of a message, in stored order.
   * @param msg - Chat message
   */
  messageImages(msg: ImageVariantMessage,): MessageAttachment[];
  /**
   * 0-based active image index; falls back to 0 when unset.
   * @param msg - Chat message
   */
  messageImageIndex(msg: ImageVariantMessage,): number;
  /**
   * Active image attachment, or null when the message has no images.
   * @param msg - Chat message
   */
  activeMessageImage(msg: ImageVariantMessage,): MessageAttachment | null;
  /**
   * Cycle the active bubble image.
   * @param msg - Chat message
   * @param delta - +1 next, -1 previous (wraps)
   */
  stepMessageImage(msg: ImageVariantMessage, delta: number,): void;
  /**
   * Open the image preview modal for one bubble image.
   * @param msg - Chat message the image belongs to
   * @param asset - Clicked image attachment
   */
  openMessageImage(msg: ImageVariantMessage, asset: MessageAttachment,): void;
  /**
   * Cycle the previewed image (mirrors the pick onto the bubble).
   * @param delta - +1 next, -1 previous (wraps)
   */
  stepPreviewImage(delta: number,): void;
  /** Close the media preview and drop the message-image list. */
  closeMediaPreview(): void;
  /**
   * Re-run the last prompt for a message as a new variant, or open the prompt
   * editor when no prompt was recorded.
   * @param msgId - Message to regenerate
   */
  regenerateMessageImage(msgId: string,): Promise<void>;
  /**
   * Remember the prompt behind a generation so regenerate can re-run it.
   * @param msgId - Target message
   * @param prompt - Prompt that was sent
   */
  rememberImagePrompt(msgId: string, prompt: string,): void;
  /**
   * Make one attachment the active variant.
   * @param msgId - Message whose attachment list holds the asset
   * @param assetId - Asset to activate
   */
  selectMessageImage(msgId: string, assetId: string,): void;
}

export const mediaVariants:
  & MediaVariantsState
  & ThisType<ChatState & MediaVariantsState> = {
    // ponytail: variant pick + last prompt are session-only (reset on reload);
    // persist when a per-message backend field exists (e.g. a messages meta
    // variant index + last image prompt) - no field/convention today, and no
    // speculative schema migration for this.
    _imageVariantIndex: {},
    _lastImagePrompt: {},
    _previewImages: null,
    _previewImageIndex: 0,
    _previewMessageId: null,

    initMediaVariants() {
      this._imageVariantIndex = {};
      this._lastImagePrompt = {};
      this._previewImages = null;
      this._previewImageIndex = 0;
      this._previewMessageId = null;
    },

    messageImages(msg,) {
      return (msg.attachments ?? []).filter((a,) => a.type === "image");
    },

    messageImageIndex(msg,) {
      const images = this.messageImages(msg,);
      const cached = this._imageVariantIndex[msg.id] ?? 0;

      return cached < images.length ? cached : 0;
    },

    activeMessageImage(msg,) {
      const images = this.messageImages(msg,);

      return images[this.messageImageIndex(msg,)] ?? null;
    },

    stepMessageImage(msg, delta,) {
      const images = this.messageImages(msg,);
      if (images.length < 2) { return; }
      this._imageVariantIndex[msg.id] = (this.messageImageIndex(msg,) + delta + images.length) % images.length;
    },

    openMessageImage(msg, asset,) {
      const images = this.messageImages(msg,);
      if (images.length === 0) { return; }
      const found = images.findIndex((a,) => a.assetId === asset.assetId);
      const index = found >= 0 ? found : 0;
      const active = images[index];
      if (!active) { return; }
      this._imageVariantIndex[msg.id] = index;
      this._previewImages = images;
      this._previewImageIndex = index;
      this._previewMessageId = msg.id;
      this.previewMediaAsset = toPreviewAsset(active,);
    },

    stepPreviewImage(delta,) {
      const images = this._previewImages;
      if (!images || images.length < 2) { return; }
      const next = (this._previewImageIndex + delta + images.length) % images.length;
      const asset = images[next];
      if (!asset) { return; }
      this._previewImageIndex = next;
      this.previewMediaAsset = toPreviewAsset(asset,);
      const msgId = this._previewMessageId;
      if (msgId) { this._imageVariantIndex[msgId] = next; }
    },

    closeMediaPreview() {
      this.previewMediaAsset = null;
      this._previewImages = null;
      this._previewImageIndex = 0;
      this._previewMessageId = null;
    },

    async regenerateMessageImage(msgId,) {
      await this.generateImageFromMessage(msgId, this._lastImagePrompt[msgId],);
    },

    rememberImagePrompt(msgId, prompt,) {
      this._lastImagePrompt[msgId] = prompt;
    },

    selectMessageImage(msgId, assetId,) {
      const msg = this.messages.find((m,) => m.id === msgId);
      if (!msg) { return; }
      const index = this.messageImages(msg,).findIndex((a,) => a.assetId === assetId);
      if (index < 0) { return; }
      this._imageVariantIndex[msgId] = index;
    },
  };
