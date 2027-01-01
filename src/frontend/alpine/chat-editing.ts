// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 300

import { safeResponseJson, } from "../../utils";
import { formatMaxUploadMb, getChatCapabilities, } from "./chat-capabilities";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";
import type { ChatState, GalleryAsset, } from "./types";

const log = rootLog.child({ module: "chat", },);

/** One uploaded-but-not-yet-sent attachment shown as a composer chip. */
interface PendingAsset {
  assetId: string;
  filename: string;
  thumbUrl?: string;
}

/** Internal composer upload state (drop-active flag + teardown handle). */
interface ComposerUploadState {
  _dropActive: boolean;
  _composerUploadCleanup: (() => void) | null;
}

/** Minimal state `uploadComposerFiles` needs (satisfied by ChatState and test mocks). */
interface UploadComposerTarget {
  activeChat: string | null;
  pendingAssets: { assetId: string; filename: string }[];
  $dispatch?: (name: string, detail: { type: string; message: string },) => void;
}

/**
 * Upload one or more files onto the pending-attachment list (shared by the
 * file picker, composer drag-drop, and image paste paths).
 * @param target
 * @param files
 */
async function uploadComposerFiles(target: UploadComposerTarget, files: FileList | File[],): Promise<void> {
  if (!target.activeChat) {
    target.$dispatch?.("show-toast", { type: "warning", message: t("toasts.selectChatFirst",), },);
    return;
  }

  const fileList = Array.from(files,);
  if (fileList.length === 0) { return; }

  // Prewarmed at chat init; a failed/malformed capabilities response leaves
  // the checks below inert (server-side 413/422 stays the backstop).
  const caps = await getChatCapabilities();

  for (const file of fileList) {
    if (caps && file.size > caps.maxUploadBytes) {
      target.$dispatch?.("show-toast", {
        type: "error",
        message: t("toasts.fileTooLarge", { max: formatMaxUploadMb(caps.maxUploadBytes,), },),
      },);

      continue;
    }

    if (caps && target.pendingAssets.length >= caps.maxAttachmentsPerMessage) {
      target.$dispatch?.("show-toast", {
        type: "error",
        message: t("toasts.attachmentLimitReached", { limit: caps.maxAttachmentsPerMessage, },),
      },);

      continue;
    }

    const formData = new FormData();
    formData.append("file", file,);
    formData.append("alt_text", file.name,);

    try {
      const res = await apiFetch("/api/v1/assets", { method: "POST", body: formData, },);
      const asset = await safeResponseJson(res,) as Record<string, any>;
      if (asset === null) {
        throw new Error("Malformed JSON response",);
      }

      const entry: PendingAsset = { assetId: asset.id, filename: file.name, };
      if (file.type.startsWith("image/",)) {
        // Same thumb convention as toAttachment (chat-actions/media.ts).
        entry.thumbUrl = `/api/v1/assets/${asset.id}/thumb`;
      }

      const pending = target.pendingAssets as PendingAsset[];
      target.pendingAssets = [...pending, entry,];
      target.$dispatch?.("show-toast", {
        type: "success",
        message: t("toasts.readyToAttach", { filename: file.name, },),
      },);
    } catch (error) {
      // feFetch rejects every non-2xx with the status attached and drops the
      // response body, so a rejected upload is not a network fault.
      const status = error instanceof Error && "status" in error ? error.status : undefined;
      const key = status ? "toasts.failedUpload" : "toasts.networkErrorUploading";
      target.$dispatch?.("show-toast", {
        type: "error",
        message: t(key, { filename: file.name, },), // i18n-dynamic-key
      },);
    }
  }
}

export const chatEditing: Partial<ChatState> & ComposerUploadState & ThisType<ChatState & ComposerUploadState> = {
  editingMessageId: null as string | null,
  editContent: "",
  previewMediaAsset: null as GalleryAsset | null,
  pendingAssets: [] as PendingAsset[],
  _dropActive: false,
  _composerUploadCleanup: null,

  /**
   * @param {string} msgId
   * @returns {void}
   */
  startEdit(msgId: string,) {
    const msgs = this.messages;
    const msg = msgs.find((m,) => m.id === msgId);
    if (!msg) { return; }
    this.editingMessageId = msgId;
    this.editContent = msg.content;
  },

  /**
   * @returns {void}
   */
  cancelEdit() {
    this.editingMessageId = null;
    this.editContent = "";
  },

  /**
   * @param {string} msgId
   * @returns {Promise<void>}
   */
  async saveEdit(msgId: string,) {
    log.info("saveEdit", { messageId: msgId, },);
    if (!this.activeChat || !this.editContent.trim()) { return; }
    try {
      await apiFetch(`/api/v1/messages/${msgId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ content: this.editContent.trim(), },),
      },);

      const msgs = this.messages;
      const msg = msgs.find((m,) => m.id === msgId);
      if (msg) { msg.content = this.editContent.trim(); }
      this.$dispatch?.("show-toast", { type: "success", message: t("toasts.messageEdited",), },);
    } catch (error) {
      // A non-2xx PATCH rejects with the status attached (not a network fault);
      // msg.content is only assigned on the success path, so a failed save
      // leaves the stored message matching what the server still holds.
      // feFetch assigns .status on every failure path, but it is undefined
      // when the request never reached the server — branch on the value.
      const status = error instanceof Error && "status" in error ? error.status : undefined;
      this.$dispatch?.("show-toast", {
        type: "error",
        message: status ? t("toasts.failedSaveEdit",) : t("toasts.networkErrorSavingEdit",),
      },);
    } finally {
      this.editingMessageId = null;
      this.editContent = "";
    }
  },

  /**
   * Resubmit an edited message as a new branch row instead of mutating the
   * original message in place.
   * @param {string} msgId
   * @returns {Promise<void>}
   */
  async resubmitEdit(msgId: string,) {
    log.info("resubmitEdit", { messageId: msgId, },);
    if (!this.activeChat || !this.editContent.trim()) { return; }
    try {
      await apiFetch(`/api/v1/chats/${this.activeChat}/messages/${msgId}/resubmit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ content: this.editContent.trim(), },),
      },);

      this.$dispatch?.("show-toast", { type: "success", message: t("toasts.messageEdited",), },);
      await this.loadMessages?.();
    } catch (error) {
      const status = error instanceof Error && "status" in error ? error.status : undefined;
      this.$dispatch?.("show-toast", {
        type: "error",
        message: status ? t("toasts.failedSaveEdit",) : t("toasts.networkErrorSavingEdit",),
      },);
    } finally {
      this.editingMessageId = null;
      this.editContent = "";
    }
  },

  /**
   * @param {string} msgId
   * @param {Event} event
   * @returns {Promise<void>}
   */
  async removeMessage(msgId: string, event: Event,) {
    log.info("removeMessage", { messageId: msgId, },);
    if (!this.activeChat) { return; }
    if (!confirm(t("modals.deleteMessage",),)) { return; }
    event.stopImmediatePropagation();
    try {
      await apiFetch(`/api/v1/messages/${msgId}`, { method: "DELETE", },);
      const msgs = this.messages;
      const filtered: typeof msgs = [];
      for (const m of msgs) { if (m.id !== msgId) { filtered.push(m,); } }
      this.messages = filtered;
      this.$dispatch?.("show-toast", { type: "success", message: t("toasts.messageRemoved",), },);
    } catch (error) {
      // A non-2xx delete rejects with the status attached (not a network
      // fault); the message list is left untouched so the row stays visible.
      const status = error instanceof Error && "status" in error ? error.status : undefined;
      this.$dispatch?.("show-toast", {
        type: "error",
        message: status ? t("toasts.failedRemove",) : t("toasts.networkErrorRemovingMessage",),
      },);
    }
  },

  /**
   * @param {string} msgId
   * @param {Event} event
   * @returns {Promise<void>}
   */
  async copyMessage(msgId: string, event: Event,) {
    log.info("copyMessage", { messageId: msgId, },);
    const msgs = this.messages;
    const msg = msgs.find((m,) => m.id === msgId);
    if (!msg) { return; }
    const button = event.currentTarget as HTMLElement | null;
    try {
      await navigator.clipboard.writeText(msg.content,);
      this.$dispatch?.("show-toast", { type: "success", message: t("toasts.copiedToClipboard",), },);
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedCopy",), },);
    }

    button?.blur();
  },

  /**
   * @param {Event} event
   * @returns {Promise<void>}
   */
  async handleAttach(event: Event,) {
    log.info("handleAttach",);
    const input = event.target as HTMLInputElement;
    const files = input.files;
    if (!files?.length) { return; }

    await uploadComposerFiles(this, files,);
    input.value = "";
  },

  /**
   * Arm composer drag-drop + image-paste upload listeners. Listeners only
   * react to external file drags (`dataTransfer.types` carries "Files"), so
   * internal HTML5 drags (message list / kanban) keep working untouched.
   * @param el - The composer form element
   * @returns Cleanup closure removing every listener (Alpine x-init teardown)
   */
  initComposerUploads(el: HTMLElement,): () => void {
    const composer = el;
    const hasFiles = (event: DragEvent,) => Array.from(event.dataTransfer?.types ?? [],).includes("Files",);
    // The highlight class is applied via the Alpine binding on the composer
    // form in input-area.html (input-drop-active).
    const setDropActive = (on: boolean,) => {
      this._dropActive = on;
    };

    let depth = 0;

    const onDragEnter = (event: DragEvent,) => {
      if (!hasFiles(event,)) { return; }
      depth++;
      setDropActive(true,);
    };

    const onDragOver = (event: DragEvent,) => {
      if (!hasFiles(event,)) { return; }
      event.preventDefault();
      setDropActive(true,);
    };

    const onDragLeave = () => {
      depth = Math.max(0, depth - 1,);
      if (depth === 0) { setDropActive(false,); }
    };

    const onDrop = (event: DragEvent,) => {
      if (!hasFiles(event,)) { return; }
      event.preventDefault();
      depth = 0;
      setDropActive(false,);
      const files = event.dataTransfer?.files;
      if (files?.length) { void uploadComposerFiles(this, files,); }
    };

    const onPaste = (event: ClipboardEvent,) => {
      const images = Array.from(event.clipboardData?.files ?? [],).filter(
        (file,) => file.type.startsWith("image/",),
      );

      if (images.length === 0) { return; }
      // Only intercept when there are image files to upload; text paste
      // falls through to the default behavior.
      event.preventDefault();
      void uploadComposerFiles(this, images,);
    };

    composer.addEventListener("dragenter", onDragEnter,);
    composer.addEventListener("dragover", onDragOver,);
    composer.addEventListener("dragleave", onDragLeave,);
    composer.addEventListener("drop", onDrop,);
    composer.addEventListener("paste", onPaste,);

    const cleanup = () => {
      composer.removeEventListener("dragenter", onDragEnter,);
      composer.removeEventListener("dragover", onDragOver,);
      composer.removeEventListener("dragleave", onDragLeave,);
      composer.removeEventListener("drop", onDrop,);
      composer.removeEventListener("paste", onPaste,);
      setDropActive(false,);
      this._composerUploadCleanup = null;
    };

    this._composerUploadCleanup = cleanup;
    return cleanup;
  },

  /**
   * @param {string} assetId
   * @returns {void}
   */
  removePendingAsset(assetId: string,) {
    const pending = this.pendingAssets;
    const filtered: typeof pending = [];
    for (const a of pending) { if (a.assetId !== assetId) { filtered.push(a,); } }
    this.pendingAssets = filtered;
  },
};
