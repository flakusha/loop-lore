// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 272

import { safeResponseJson, } from "../../../utils";
import { apiFetch, } from "../htmx";
import { t, } from "../i18n";
import { jsonBody, } from "../json";
import { log as rootLog, } from "../logger";
import type { ChatState, } from "../types";
import { audioActionHandlers, } from "./audio";
import { battleActionHandlers, } from "./battle";
import { emotionAvatarActionHandlers, } from "./emotion-avatars";
import { entityActionHandlers, } from "./entities";
import { entityCopyActionHandlers, } from "./entity-copy";
import { type DispatchCtx, dispatchGenerationAction, dispatchQuestAction, } from "./generation-helpers";
import { harnessActionHandlers, } from "./harness";
import { itemActionHandlers, } from "./item-actions";
import { wizardActionHandlers, } from "./wizard";
import { worldActionHandlers, } from "./world-actions";

const log = rootLog.child({ module: "chat-actions", },);

export const dispatch: Partial<ChatState> & ThisType<ChatState> = {
  /**
   * Dispatch a command action returned by the backend.
   *
   * Maps action strings to the appropriate API endpoint and fires the request.
   * Generation actions connect SSE for real-time progress streaming.
   * @param action - Action identifier from CommandResult.action
   * @param payload - Action payload from CommandResult.actionPayload
   * @param chatId - Active chat ID
   */
  async dispatchCommandAction(action: string, payload: Record<string, unknown> | null, chatId: string,) {
    log.info("dispatchCommandAction", { action, chatId, },);

    const handler = actionHandlers[action];
    if (handler) {
      await handler(this, payload, chatId,);
      return;
    }

    log.warn("Unknown command action", { action, },);
    this.$dispatch?.("show-toast", {
      type: "warning",
      message: t("toasts.unknownAction", { action, },),
    },);
  },
};

// ── Action handlers (extracted for cognitive complexity) ──────

export type ActionHandler = (
  ctx: DispatchCtx & Partial<ChatState>,
  payload: Record<string, unknown> | null,
  chatId: string,
) => Promise<void> | void;

const actionHandlers: Record<string, ActionHandler> = {
  ...audioActionHandlers,
  ...battleActionHandlers,
  ...emotionAvatarActionHandlers,
  ...itemActionHandlers,
  ...harnessActionHandlers,
  ...entityActionHandlers,
  ...entityCopyActionHandlers,
  ...wizardActionHandlers,
  ...worldActionHandlers,

  "generate-image": async (ctx, payload, chatId,) => {
    // Avatar Dogfood slice 1: /avatar rides the same action; its payload only
    // adds bindActorAvatar, forwarded so the route binds generated variants.
    const body: Record<string, unknown> = { prompt: (payload?.prompt as string) ?? "", chatId, };
    if (typeof payload?.bindActorAvatar === "string" && payload.bindActorAvatar) {
      body.bindActorAvatar = payload.bindActorAvatar;
    }

    // img2img affordance: never submit while the init image is still
    // uploading, and arm the workflow only when an asset is attached.
    if (ctx._initImage?.uploading) {
      ctx.$dispatch?.("show-toast", { type: "warning", message: "Init image upload is still in progress", },);
      return;
    }

    const initBody = ctx.initImageBody?.() ?? {};
    Object.assign(body, initBody,);
    const submitted = await dispatchGenerationAction(
      ctx,
      "/api/v1/generation/image",
      body,
      "Image generation",
      chatId,
    );

    // Drop a stale selection when the run could not be started.
    if (!submitted && initBody.init_image) { ctx.clearInitImage?.(); }
  },

  "imgedit": async (ctx, payload, chatId,) => {
    const params = (payload?.params as Record<string, unknown>) ?? {};
    const body: Record<string, unknown> = {
      template_id: (payload?.template_id as string) ?? "",
      backend: (payload?.backend as string) ?? "comfyui",
      params,
      chatId,
      // Only the shared helper's guard reads this; the image-edit route
      // reads the prompt from params and ignores the extra top-level field.
      prompt: params.prompt,
    };

    if (typeof payload?.messageId === "string") { body.messageId = payload.messageId; }
    await dispatchGenerationAction(ctx, "/api/v1/image-edit/run", body, "Image edit", chatId,);
  },
  "generate-video": async (ctx, payload, chatId,) => {
    await dispatchGenerationAction(
      ctx,
      "/api/v1/generation/video",
      { prompt: (payload?.prompt as string) ?? "", chatId, },
      "Video generation",
      chatId,
    );
  },

  "generate-caption": async (ctx, payload, chatId,) => {
    const assetIds = (payload?.assetIds as string[]) ?? [];
    if (assetIds.length === 0) {
      ctx.$dispatch?.("show-toast", { type: "warning", message: t("toasts.noAssetsToCaption",), },);
      return;
    }

    await dispatchGenerationAction(
      ctx,
      "/api/v1/generation/caption",
      { chatId, assetIds, },
      "Captioning",
      chatId,
    );
  },

  "link-asset": async (ctx, payload,) => {
    const assetId = (payload?.assetId as string) ?? "";
    const entityType = (payload?.entityType as string) ?? "";
    const entityId = (payload?.entityId as string) ?? "";
    const filename = (payload?.filename as string) ?? assetId;
    if (!assetId || !entityType || !entityId) {
      log.warn("link-asset: missing required payload fields", { payload, },);
      return;
    }

    const target = entityType === "message" ? `message ${entityId}` : "this chat";
    if (!confirm(`Attach "${filename}" to ${target}?`,)) { return; }
    try {
      const res = await apiFetch(`/api/v1/assets/${assetId}/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ entityType, entityId, },),
      },);

      ctx.$dispatch?.("show-toast", {
        type: res.ok ? "success" : "error",
        message: res.ok
          ? t("toasts.assetLinked", { filename, },)
          : t("toasts.assetLinkFailed", { filename, },),
      },);
    } catch {
      ctx.$dispatch?.("show-toast", { type: "error", message: t("toasts.assetLinkFailed", { filename, },), },);
    }
  },

  "loc-update": async (ctx, payload,) => {
    const locId = (payload?.locId as string) ?? "";
    const worldId = (payload?.worldId as string) ?? "";
    const name = (payload?.name as string) ?? "";
    const updates = (payload?.updates ?? {}) as Record<string, unknown>;
    if (!locId || !worldId || Object.keys(updates,).length === 0) {
      log.warn("loc-update: missing required payload fields", { payload, },);
      return;
    }

    if (!confirm(`Apply the pending update to location "${name || locId}"?`,)) { return; }
    try {
      const res = await apiFetch(`/api/v1/worlds/${worldId}/locations/${locId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: jsonBody(updates,),
      },);

      ctx.$dispatch?.("show-toast", {
        type: res.ok ? "success" : "error",
        message: res.ok ? t("toasts.locationUpdated",) : t("toasts.failedUpdateLocation",),
      },);
    } catch {
      ctx.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedUpdateLocation",), },);
    }
  },

  "impersonate-toggle": async (ctx, payload, chatId,) => {
    const mode = (payload?.mode as string) ?? "toggle";
    if (mode === "off") {
      await apiFetch(`/api/v1/chats/${chatId}/impersonate`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ impersonateActorId: null, },),
      },);

      ctx.impersonationActive = false;
      ctx.impersonatingActorId = null;
      ctx.$dispatch?.("show-toast", { type: "info", message: t("toasts.impersonationEnded",), },);
    } else {
      await (ctx as { toggleImpersonate(): Promise<void> }).toggleImpersonate();
    }
  },

  "impersonate-select": async (ctx, payload, chatId,) => {
    const characterName = (payload?.characterName as string) ?? "";
    if (!characterName) { return; }
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/participants`, {
        headers: { Accept: "application/json", },
      },);

      if (!res.ok) { return; }
      const participants = await safeResponseJson(res,) as any;
      if (participants === null) { throw new Error("Malformed JSON response",); }
      const target = participants.find(
        (p: { display_name?: string; actor_type?: string },) =>
          p.actor_type === "character" &&
          p.display_name?.toLowerCase() === characterName.toLowerCase(),
      );

      if (!target) {
        ctx.$dispatch?.("show-toast", {
          type: "warning",
          message: t("toasts.characterNotFound", { name: characterName, },),
        },);

        return;
      }

      const putRes = await apiFetch(`/api/v1/chats/${chatId}/impersonate`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ impersonateActorId: target.actor_id, },),
      },);

      if (putRes.ok) {
        ctx.impersonationActive = true;
        ctx.impersonatingActorId = target.actor_id;
        ctx.$dispatch?.("show-toast", {
          type: "info",
          message: t("toasts.playingAs", { name: target.display_name || characterName, },),
        },);
      } else {
        const err = await safeResponseJson(putRes,) as any;
        if (err === null) { throw new Error("Malformed JSON response",); }
        ctx.$dispatch?.("show-toast", {
          type: "error",
          message: err.error || t("toasts.failedStartImpersonation",),
        },);
      }
    } catch {
      ctx.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkErrorResolvingCharacter",), },);
    }
  },

  "char-update": async (ctx, payload,) => {
    const charId = (payload?.charId as string) ?? "";
    const name = (payload?.name as string) ?? "";
    const updates = (payload?.updates ?? {}) as Record<string, unknown>;
    const contentVersion = payload?.contentVersion as number | undefined;
    if (!charId || Object.keys(updates,).length === 0 || contentVersion === undefined) {
      log.warn("char-update: missing required payload fields", { payload, },);
      return;
    }

    if (!confirm(`Apply the pending update to character "${name || charId}"?`,)) { return; }
    try {
      const res = await apiFetch(`/api/v1/actors/${charId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ ...updates, contentVersion, },),
      },);

      let failed = !res.ok;
      if (res.ok) {
        const body = (await safeResponseJson(res,) ?? null) as { ok?: boolean } | null;
        failed = body?.ok === false;
      }

      ctx.$dispatch?.("show-toast", {
        type: failed ? "error" : "success",
        message: failed ? t("toasts.failedUpdateCharacter",) : t("toasts.characterUpdated", { name, },),
      },);
    } catch {
      ctx.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedUpdateCharacter",), },);
    }
  },

  "item-update": async (ctx, payload,) => {
    const itemId = (payload?.itemId as string) ?? "";
    const worldId = (payload?.worldId as string) ?? "";
    const name = (payload?.name as string) ?? "";
    const updates = (payload?.updates ?? {}) as Record<string, unknown>;
    if (!itemId || !worldId || Object.keys(updates,).length === 0) {
      log.warn("item-update: missing required payload fields", { payload, },);
      return;
    }

    if (!confirm(`Apply the pending update to item "${name || itemId}"?`,)) { return; }
    try {
      const res = await apiFetch(`/api/v1/worlds/${worldId}/items/${itemId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: jsonBody(updates,),
      },);

      ctx.$dispatch?.("show-toast", {
        type: res.ok ? "success" : "error",
        message: res.ok ? t("toasts.itemUpdated",) : t("toasts.failedUpdateItem",),
      },);
    } catch {
      ctx.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedUpdateItem",), },);
    }
  },

  "create-quest": async (ctx, payload, chatId,) => {
    await dispatchQuestAction(ctx, typeof payload?.description === "string" ? payload.description : "", chatId,);
  },

  "harness-open": (_ctx, payload,) => {
    const tab = payload?.tab === "harnessQueue" ? "harnessQueue" : "harness";
    window.location.href = `/views/admin#${tab}`;
  },

  "review-entity": (_ctx, payload,) => {
    log.info("review-entity action — display only", { payload, },);
  },
};
