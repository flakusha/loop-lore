// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 280

import { safeResponseJson, } from "../../../utils";
import { getThrownErrorMessage, } from "../../fe-fetch";
import { requireActiveChat, } from "../chat-guards";
import { apiFetch, } from "../htmx";
import { t, } from "../i18n";
import { imageGenOptions, type ImageGenOptionsState, mergeImageGenOptions, } from "../image-gen-options";
import { capImagePrompt, imagePrompt, type ImagePromptState, } from "../image-prompt";
import { jsonBody, } from "../json";
import { log as rootLog, } from "../logger";
import { mediaGenOptions, type MediaGenOptionsState, } from "../media-gen-options";
import type { ChatState, MessageAttachment, } from "../types";
import { mediaVariants, type MediaVariantsState, } from "./media-variants";

const log = rootLog.child({ module: "chat-actions", },);

/** One asset row returned by `POST /api/v1/generation/image` (`{ data: assets }`). */
interface GeneratedImageAsset {
  id: string;
  url: string;
  filename: string;
  mimeType?: string;
}

/** Image-generation state/actions spread into the chat component beside ChatState. */
export interface MediaState
  extends
    ImageGenOptionsState,
    ImagePromptState,
    MediaGenOptionsState,
    MediaVariantsState,
    Pick<ChatState, "generateImageFromMessage">
{
  /** Per-message in-flight flag: busy indicator + duplicate-send guard. */
  _imageGenerating: Record<string, boolean>;
  /** Messages whose in-flight run the user asked to cancel (one toast, not two). */
  _imageCancelled: Record<string, boolean>;
  /**
   * Ask the server to cancel the active generation for this chat.
   * @param messageId - Message whose in-flight generation is being stopped
   */
  cancelImageGeneration(messageId: string,): Promise<void>;
}

/**
 * Map one generated asset onto the attachment shape the bubble renders
 * (`_bubble-content-media.html`). Width/height stay unknown until the next
 * server reload fills them in from the asset row.
 * @param asset - Generated asset row
 * @param order - Display order within the message
 * @returns The attachment entry
 */
function toAttachment(asset: GeneratedImageAsset, order: number,): MessageAttachment {
  return {
    assetId: asset.id,
    order,
    caption: "",
    label: "generated",
    url: asset.url,
    thumbUrl: `/api/v1/assets/${asset.id}/thumb`,
    filename: asset.filename,
    mimeType: asset.mimeType ?? "image/png",
    type: "image",
    width: 0,
    height: 0,
  };
}

/**
 * Merge generated assets into a message's attachment list, deduped by
 * assetId so a later chat reload cannot duplicate a row.
 * @param messages - Chat thread messages
 * @param messageId - Source message the images belong to
 * @param assets - Asset rows parsed from the generation response
 * @returns The last appended attachment, or null when nothing was new
 */
function mergeGeneratedImages(
  messages: ChatState["messages"],
  messageId: string,
  assets: readonly GeneratedImageAsset[],
): MessageAttachment | null {
  const msg = messages.find((m,) => m.id === messageId);
  if (!msg) { return null; }
  const attachments = msg.attachments ?? [];
  const known = new Set(attachments.map((a,) => a.assetId),);
  let order = attachments.length;
  let appended: MessageAttachment | null = null;
  for (const asset of assets) {
    if (!asset?.id || known.has(asset.id,)) { continue; }
    known.add(asset.id,);
    appended = toAttachment(asset, order,);
    attachments.push(appended,);
    order += 1;
  }

  msg.attachments = attachments;

  return appended;
}

/**
 * Refresh the gallery after a generation without letting a stale gallery
 * failure mask the successful generation.
 * @param ctx - Anything exposing the gallery loader
 */
async function refreshGalleryQuietly(ctx: Pick<ChatState, "loadGalleryAssets">,): Promise<void> {
  try {
    await ctx.loadGalleryAssets();
  } catch (error) {
    log.warn("gallery refresh failed after image generation", { error: String(error,), },);
  }
}

/** Minimal chat state the draft request and admission need. */
interface ImageDraftDeps {
  activeChat: string | null;
  _imagePromptText: string;
  $dispatch?: (event: string, detail?: unknown,) => void;
}

/**
 * Request an assistant image prompt from chat state, then gate it on user
 * admission. The native confirm dialog is this codebase's confirmation
 * convention (Enter / OK accepts, Escape / Cancel declines) - the same gate
 * /modify and every entity action use. Nothing is generated here.
 * @param deps - chat state fields the request and admission need
 * @param msgId - message the image is generated for
 * @returns the admitted prompt, or null when declined or unavailable
 */
async function requestImageDraft(deps: ImageDraftDeps, msgId: string,): Promise<string | null> {
  try {
    const res = await apiFetch("/api/v1/generation/image", {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: jsonBody({ chatId: deps.activeChat, messageId: msgId, },),
    },);

    const body = await safeResponseJson(res,) as { draft?: { prompt?: string } } | null;
    const draft = capImagePrompt(body?.draft?.prompt?.trim() ?? "",);
    if (!draft) {
      deps.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedGenerateImage",), },);
      return null;
    }

    // Keep the draft visible/editable behind the modal: declining leaves it.
    deps._imagePromptText = draft;
    return confirm(t("toasts.confirmGenerateDraftPrompt", { draft, },),) ? draft : null;
  } catch (error) {
    const status = (error as { status?: number } | null)?.status;
    deps.$dispatch?.("show-toast", {
      type: "error",
      message: status ? t("toasts.failedGenerateImage",) : t("toasts.networkErrorGeneratingImage",),
    },);

    return null;
  }
}

export const media: Partial<ChatState> & MediaState & ThisType<ChatState & MediaState> = {
  ...imagePrompt,
  ...imageGenOptions,
  ...mediaGenOptions,
  ...mediaVariants,
  _imageGenerating: {},
  _imageCancelled: {},

  async cancelImageGeneration(messageId,) {
    const chatId = this.activeChat;
    if (!chatId) { return; }
    log.info("cancelImageGeneration", { chatId, messageId, },);
    // The in-flight run will report a 409; this action reports the cancel instead.
    this._imageCancelled[messageId] = true;
    try {
      const res = await apiFetch("/api/v1/generation/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({
          chatId,
          reason: "user_cancel",
          source: "user",
          detail: "User cancelled image generation",
        },),
      },);

      const data = await safeResponseJson(res,) as { ok?: boolean; error?: string } | null;
      if (data === null) { throw new Error("Malformed JSON response",); }
      if (data.ok) {
        this.$dispatch?.("show-toast", { type: "info", message: t("toasts.generationCancelled",), },);
      } else {
        // Nothing was cancelled (404 = nothing in flight): let the run's own
        // 409 notice through instead of suppressing it.
        delete this._imageCancelled[messageId];
        this.$dispatch?.("show-toast", {
          type: "error",
          message: data.error ?? t("toasts.failedCancelGeneration",),
        },);
      }
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      // Nothing was cancelled (404 = nothing in flight): let the run's own
      // 409 notice through instead of suppressing it.
      delete this._imageCancelled[messageId];
      if (status === 404) { return; }

      this.$dispatch?.("show-toast", {
        type: "error",
        message: status
          ? getThrownErrorMessage(error, t("toasts.failedCancelGeneration",),)
          : t("toasts.networkErrorCancellingGeneration",),
      },);
    }
  },

  /**
   * Open the prompt editor, or generate when an edited prompt is supplied.
   * @param {string} msgId
   * @param {string} [promptOverride] - Edited prompt; omitted opens the editor
   * @returns {Promise<void>}
   */
  async generateImageFromMessage(msgId: string, promptOverride?: string,) {
    log.info("generateImageFromMessage", { messageId: msgId, },);
    if (promptOverride === undefined) {
      this.openImagePrompt(msgId,);
      return;
    }

    if (!requireActiveChat(this,)) { return; }
    // Busy guard: a second click while the request is in flight must not
    // queue another paid render (the button toggles to cancel instead).
    if (this._imageGenerating[msgId]) { return; }

    this._imageGenerating[msgId] = true;
    try {
      // A blank prompt asks the assistant to draft one from chat state; the
      // draft is admitted by the user before anything is sent.
      let prompt = capImagePrompt(promptOverride.trim(),);
      if (!prompt) {
        prompt = (await requestImageDraft(this, msgId,)) ?? "";
        if (!prompt) { return; }
      }

      // Remember the prompt so regenerate can re-run it without the editor.
      this.rememberImagePrompt(msgId, prompt,);

      // Close only once the send is accepted: a refusal keeps the edited prompt.
      if (this._imagePromptOpen && this._imagePromptMessageId === msgId) { this.closeImagePrompt(); }
      const res = await apiFetch("/api/v1/generation/image", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody(
          mergeImageGenOptions({
            chatId: this.activeChat,
            messageId: msgId,
            prompt,
          }, this._imageGenOptions,),
        ),
      },);

      const body = await safeResponseJson(res,) as { data?: GeneratedImageAsset[] } | null;
      if (body === null) { throw new Error("Malformed JSON response",); }
      const appended = mergeGeneratedImages(this.messages, msgId, body.data ?? [],);
      // Show the fresh variant immediately instead of the previous pick.
      if (appended) { this.selectMessageImage(msgId, appended.assetId,); }
      await refreshGalleryQuietly(this,);
      this.$dispatch?.("show-toast", { type: "info", message: t("toasts.imageGenerationStarted",), },);
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      if (status === 409) {
        // Cancelled runs discard their output server-side; not an error. A
        // user-requested cancel already toasted, so only report the rest.
        if (!this._imageCancelled[msgId]) {
          this.$dispatch?.("show-toast", { type: "info", message: t("toasts.generationCancelled",), },);
        }
      } else if (status === 501) {
        this.$dispatch?.("show-toast", {
          type: "info",
          message: t("toasts.imageGenerationNotConfigured",),
        },);
      } else {
        this.$dispatch?.("show-toast", {
          type: "error",
          message: status
            ? getThrownErrorMessage(error, t("toasts.failedGenerateImage",),)
            : t("toasts.networkErrorGeneratingImage",),
        },);
      }
    } finally {
      // Success, error, timeout, or abort all land here.
      this._imageGenerating[msgId] = false;
      delete this._imageCancelled[msgId];
    }
  },

  /**
   * @param {string} msgId
   * @returns {Promise<void>}
   */
  async captionMessage(msgId: string,) {
    log.info("captionMessage", { messageId: msgId, },);
    const msg = this.messages.find((m,) => m.id === msgId);
    if (!msg) { return; }
    const attachments = msg.attachments ?? [];
    const imageAttachments: NonNullable<typeof msg.attachments> = [];
    for (const a of attachments) { if (a.type === "image") { imageAttachments.push(a,); } }
    if (imageAttachments.length === 0) {
      this.$dispatch?.("show-toast", { type: "warning", message: t("toasts.noImagesToCaption",), },);
      return;
    }

    try {
      await apiFetch("/api/v1/generation/caption", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({
          chatId: this.activeChat,
          messageId: msgId,
          assetIds: Array.from(imageAttachments, (a,) => a.assetId,),
        },),
      },);

      this.$dispatch?.("show-toast", { type: "info", message: t("toasts.captioningStarted",), },);
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      if (status === 501) {
        this.$dispatch?.("show-toast", {
          type: "info",
          message: t("toasts.captioningNotConfigured",),
        },);
      } else {
        this.$dispatch?.("show-toast", {
          type: "error",
          message: status ? t("toasts.failedCaption",) : t("toasts.networkErrorCaptioning",),
        },);
      }
    }
  },
};
