// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Image variant navigation for message attachments: one active image per
 * message with prev/next/regenerate, mirrored into the media preview modal.
 *
 * Selection is client-local: localStorage keyed by chat + message storing the
 * assetId. Attachment rows carry no "selected" field and adding one would mean
 * a DB migration, so the smallest persistence that survives reload wins;
 * the tradeoff is that the pick does not follow the user across devices.
 */
import type { ChatState, GalleryAsset, MessageAttachment, } from "../types";

/** One chat message as stored in ChatState. */
type ChatMessage = ChatState["messages"][number];
/** Fields the image-variant helpers read from a message. */
export type ImageVariantMessage = Pick<ChatMessage, "id" | "attachments">;

const VARIANT_STORAGE_PREFIX = "loop-lore:image-variant:";
const LAST_PROMPT_PREFIX = "loop-lore:image-prompt:";

/**
 * Per-chat, per-message storage key for a client-local preference.
 * @param prefix - Namespace of the stored value
 * @param chatId - Active chat (null outside a chat view)
 * @param msgId - Target message
 * @returns The localStorage key
 */
function storageKey(prefix: string, chatId: string | null, msgId: string,): string {
  return `${prefix}${chatId ?? "none"}:${msgId}`;
}

/**
 * Read a stored value; storage can be missing or throw (private mode).
 * @param key - localStorage key
 * @returns The stored string, or null
 */
function readStored(key: string,): string | null {
  try {
    return globalThis.localStorage?.getItem(key,) ?? null;
  } catch {
    return null;
  }
}

/**
 * Persist a value; failure only costs reload persistence, never the action.
 * @param key - localStorage key
 * @param value - Value to store
 */
function writeStored(key: string, value: string,): void {
  try {
    globalThis.localStorage?.setItem(key, value,);
  } catch {
    // Storage unavailable: the selection still lives in _imageVariantIndex.
  }
}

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
  /** Per-message active image variant (in-memory cache of the persisted pick). */
  _imageVariantIndex: Record<string, number>;
  /** Image attachments backing the media preview when opened from a bubble. */
  _previewImages: MessageAttachment[] | null;
  _previewImageIndex: number;
  _previewMessageId: string | null;
  /**
   * Image attachments of a message, in stored order.
   * @param msg - Chat message
   */
  messageImages(msg: ImageVariantMessage,): MessageAttachment[];
  /**
   * 0-based active image index; restores the persisted pick on first use.
   * @param msg - Chat message
   */
  messageImageIndex(msg: ImageVariantMessage,): number;
  /**
   * Active image attachment, or null when the message has no images.
   * @param msg - Chat message
   */
  activeMessageImage(msg: ImageVariantMessage,): MessageAttachment | null;
  /**
   * Cycle the active bubble image and persist the pick.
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
   * Make one attachment the active variant and persist the pick.
   * @param msgId - Message whose attachment list holds the asset
   * @param assetId - Asset to activate
   */
  selectMessageImage(msgId: string, assetId: string,): void;
}

/**
 * Remember the prompt behind a generation so regenerate can re-run it.
 * @param chatId - Chat the message belongs to
 * @param msgId - Target message
 * @param prompt - Prompt that was sent
 */
export function rememberImagePrompt(chatId: string, msgId: string, prompt: string,): void {
  writeStored(storageKey(LAST_PROMPT_PREFIX, chatId, msgId,), prompt,);
}

export const mediaVariants:
  & MediaVariantsState
  & ThisType<ChatState & MediaVariantsState> = {
    _imageVariantIndex: {},
    _previewImages: null,
    _previewImageIndex: 0,
    _previewMessageId: null,

    messageImages(msg,) {
      return (msg.attachments ?? []).filter((a,) => a.type === "image");
    },

    messageImageIndex(msg,) {
      const images = this.messageImages(msg,);
      if (images.length === 0) { return 0; }
      const key = storageKey(VARIANT_STORAGE_PREFIX, this.activeChat, msg.id,);
      const cached = this._imageVariantIndex[key];
      if (cached !== undefined && cached < images.length) { return cached; }
      const stored = readStored(key,);
      const found = stored ? images.findIndex((a,) => a.assetId === stored) : -1;
      const index = found >= 0 ? found : 0;
      this._imageVariantIndex[key] = index;

      return index;
    },

    activeMessageImage(msg,) {
      const images = this.messageImages(msg,);

      return images[this.messageImageIndex(msg,)] ?? null;
    },

    stepMessageImage(msg, delta,) {
      const images = this.messageImages(msg,);
      if (images.length < 2) { return; }
      const next = (this.messageImageIndex(msg,) + delta + images.length) % images.length;
      const asset = images[next];
      if (!asset) { return; }
      const key = storageKey(VARIANT_STORAGE_PREFIX, this.activeChat, msg.id,);
      this._imageVariantIndex[key] = next;
      writeStored(key, asset.assetId,);
    },

    openMessageImage(msg, asset,) {
      const images = this.messageImages(msg,);
      if (images.length === 0) { return; }
      const found = images.findIndex((a,) => a.assetId === asset.assetId);
      const index = found >= 0 ? found : 0;
      const active = images[index];
      if (!active) { return; }
      const key = storageKey(VARIANT_STORAGE_PREFIX, this.activeChat, msg.id,);
      this._imageVariantIndex[key] = index;
      writeStored(key, active.assetId,);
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
      if (msgId) {
        const key = storageKey(VARIANT_STORAGE_PREFIX, this.activeChat, msgId,);
        this._imageVariantIndex[key] = next;
        writeStored(key, asset.assetId,);
      }
    },

    closeMediaPreview() {
      this.previewMediaAsset = null;
      this._previewImages = null;
      this._previewImageIndex = 0;
      this._previewMessageId = null;
    },

    async regenerateMessageImage(msgId,) {
      const stored = readStored(storageKey(LAST_PROMPT_PREFIX, this.activeChat, msgId,),);
      await this.generateImageFromMessage(msgId, stored ?? undefined,);
    },

    selectMessageImage(msgId, assetId,) {
      const msg = this.messages.find((m,) => m.id === msgId);
      if (!msg) { return; }
      const index = this.messageImages(msg,).findIndex((a,) => a.assetId === assetId);
      if (index < 0) { return; }
      const key = storageKey(VARIANT_STORAGE_PREFIX, this.activeChat, msgId,);
      this._imageVariantIndex[key] = index;
      writeStored(key, assetId,);
    },
  };
