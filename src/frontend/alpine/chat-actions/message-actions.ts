// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Message action-row actions (TASK-chat-feature-component-buttons):
 * per-message `Improve` (user-authored messages) and `Attach` (any message)
 * affordances.
 *
 * Improve runs the shared prompt-improvement service over the message
 * content and persists the result with an in-place PATCH splice — the thread
 * is never reloaded, so scroll position is preserved (AC2). Attach opens the
 * asset picker, POSTs the chosen asset to `/messages/:id/attachments`, then
 * refetches that single message to refresh its enriched attachment rows.
 */
import { safeResponseJson, } from "../../../utils";
import type { GalleryAsset, MessageActionsState, } from "../chat-types/message-actions-state";
import type { Message, } from "../chat-types/messages";
import { apiFetch, } from "../htmx";
import { t, } from "../i18n";
import { jsonBody, } from "../json";
import { log as rootLog, } from "../logger";
import type { ChatState, } from "../types";
import { requestImprovedContent, } from "./prompt-request";

const log = rootLog.child({ module: "chat", },);

/**
 * One selectable asset kind in the attach picker. The registry below is the
 * extensible slot (AC7): registering a new kind widens the picker without
 * touching the attach flow.
 */
export interface AssetPickerKind {
  /** Stable kind id (e.g. `"image"`, future `"audio"` / `"video"` / `"file"`). */
  kind: string;
  /** Human label for kind headers/aria. */
  label: string;
  /** True when the gallery row belongs to this kind. */
  matches: (asset: GalleryAsset,) => boolean;
}

/**
 * Registered picker kinds. Images ship first; future kinds (audio/video/file)
 * register here and appear in the picker automatically (AC7).
 */
export const ASSET_PICKER_KINDS: AssetPickerKind[] = [
  {
    kind: "image",
    label: "Images",
    matches: (asset,) => asset.type === "image" || (asset.mime_type?.startsWith("image/",) ?? false),
  },
];

/**
 * Filter gallery rows down to assets accepted by at least one registered
 * kind. Exposed for tests that prove registry extensibility.
 * @param assets - Raw gallery rows from `GET /api/v1/assets`
 * @param kinds - Kind registry; defaults to `ASSET_PICKER_KINDS`
 * @returns {GalleryAsset[]}
 */
export function filterPickerAssets(
  assets: GalleryAsset[],
  kinds: AssetPickerKind[] = ASSET_PICKER_KINDS,
): GalleryAsset[] {
  return assets.filter((asset,) => kinds.some((k,) => k.matches(asset,)));
}

type MessageActionsCtx = ChatState & MessageActionsState;

export const messageActions: Partial<MessageActionsState> & ThisType<MessageActionsCtx> = {
  _improvingMessageId: null,
  _improvePreview: null,
  _assetPickerFor: null,
  _assetPickerAssets: [],
  _assetPickerLoading: false,

  /**
   * Improve a user-authored message: run the shared prompt-improve service
   * over its content and open a preview-confirm modal. Nothing is persisted
   * until `acceptImprovePreview`; the modal is the only guard on this path
   * (unlike the toolbar there is no undo).
   * @param messageId - Target message id
   */
  async improveMessage(messageId: string,) {
    const msg = this.messages.find((m,) => m.id === messageId);
    if (!msg || msg.role !== "user" || msg.content.length === 0) { return; }
    if (!this.activeChat) {
      // No chat to attribute the prompt to. Pre-flight guard so we never send a
      // null chatId, but the affordance is still user-visible — surface the same
      // failure toast the server rejection produced before this guard existed.
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.messageImproveFailed",), },);
      return;
    }

    if (this._improvingMessageId === messageId || this._improvePreview) { return; }
    const before = msg.content;
    const chatId = this.activeChat;
    this._improvingMessageId = messageId;
    try {
      const improved = await requestImprovedContent({
        chatId,
        level: this.isGroupChat ? "style-group" : "style-chat",
        text: before,
      },);

      if (!improved) {
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.messageImproveFailed",), },);
        return;
      }

      // Stale while in flight: the message changed or the chat switched.
      if (this.activeChat !== chatId || msg.content !== before) { return; }

      this._improvePreview = { messageId, chatId, before, after: improved, };
    } catch (err) {
      log.error("message improve failed", undefined, { messageId, error: String(err,), },);
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.messageImproveFailed",), },);
    } finally {
      this._improvingMessageId = null;
    }
  },

  /**
   * Apply the previewed Improve candidate: PATCH first, then splice in place.
   * Stale candidates (message deleted or edited, chat switched) close silently.
   */
  async acceptImprovePreview() {
    const preview = this._improvePreview;
    if (!preview || this._improvingMessageId) { return; }
    const msg = this.messages.find((m,) => m.id === preview.messageId);
    if (!msg || msg.content !== preview.before || this.activeChat !== preview.chatId) {
      this._improvePreview = null;
      return;
    }

    this._improvingMessageId = preview.messageId;
    try {
      const patch = await apiFetch(
        `/api/v1/messages/${preview.messageId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ content: preview.after, },),
        } as Parameters<typeof apiFetch>[1],
      );

      if (!patch.ok) {
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.messageImproveFailed",), },);
        return;
      }

      // In-place splice: the same message object is mutated, so Alpine's
      // keyed list keeps DOM/scroll position untouched.
      msg.content = preview.after;
      msg.edited_at = new Date().toISOString();
      // groupedMessages caches cloned rows keyed by id/status; invalidate it so
      // the bubble re-renders with the spliced content.
      this._groupedKey = "";
      this._groupedCache = null;
      this.$dispatch?.("show-toast", { type: "success", message: t("toasts.messageImproved",), },);
    } catch (err) {
      log.error("message improve failed", undefined, { messageId: preview.messageId, error: String(err,), },);
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.messageImproveFailed",), },);
    } finally {
      this._improvingMessageId = null;
      this._improvePreview = null;
    }
  },

  /** Discard the previewed Improve candidate; the message stays untouched. */
  rejectImprovePreview() {
    if (this._improvingMessageId) { return; }
    this._improvePreview = null;
  },

  /**
   * Open the attach picker for one message and load the chat gallery,
   * filtered through the registered kind registry.
   * @param messageId - Message the picker will attach to
   */
  async openAssetPicker(messageId: string,) {
    if (!this.activeChat) { return; }
    this._assetPickerFor = messageId;
    this._assetPickerAssets = [];
    this._assetPickerLoading = true;
    try {
      const res = await apiFetch(
        `/api/v1/assets?entity_type=chat&entity_id=${this.activeChat}&pageSize=200`,
      );

      if (!res.ok) { throw new Error(`gallery fetch ${String(res.status,)}`,); }
      const data = await safeResponseJson(res,) as any;
      if (data === null) { throw new Error("Malformed JSON response",); }
      const rows: GalleryAsset[] = Array.isArray(data?.data,) ? data.data : [];
      this._assetPickerAssets = filterPickerAssets(rows,);
    } catch (err) {
      log.error("asset picker load failed", undefined, { messageId, error: String(err,), },);
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.assetPickerLoadFailed",), },);
      this.closeAssetPicker();
    } finally {
      this._assetPickerLoading = false;
    }
  },

  /** Close the attach picker and drop its loaded rows. */
  closeAssetPicker() {
    this._assetPickerFor = null;
    this._assetPickerAssets = [];
    this._assetPickerLoading = false;
  },

  /**
   * Attach a gallery asset to an already-sent message, then refetch that
   * single message so its enriched attachment row (url/type/dimensions)
   * renders without a thread reload.
   * @param messageId - Message to attach to
   * @param assetId - Owned gallery asset id
   */
  async attachAssetToMessage(messageId: string, assetId: string,) {
    try {
      const res = await apiFetch(
        `/api/v1/messages/${messageId}/attachments`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ assetId, },),
        } as Parameters<typeof apiFetch>[1],
      );

      if (!res.ok) {
        const err = ((await safeResponseJson(res,)) ?? ({ message: undefined, })) as { message?: string };
        this.$dispatch?.("show-toast", {
          type: "error",
          message: err?.message ?? t("toasts.assetAttachFailed",),
        },);

        return;
      }

      const refreshed = await apiFetch(`/api/v1/messages/${messageId}`,);
      if (refreshed.ok) {
        const body = await safeResponseJson(refreshed,) as any;
        if (body === null) { throw new Error("Malformed JSON response",); }
        const target = this.messages.find((m,) => m.id === messageId);
        if (target && Array.isArray(body?.attachments,)) {
          target.attachments = body.attachments as Message["attachments"];
        }
      }

      this.closeAssetPicker();
      this.$dispatch?.("show-toast", { type: "success", message: t("toasts.assetAttached",), },);
    } catch (err) {
      log.error("message attach failed", undefined, { messageId, assetId, error: String(err,), },);
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.assetAttachFailed",), },);
    }
  },
};
