// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Generation / quest command-action API helpers.
 *
 * `dispatchGenerationAction` posts a generation request and wires SSE;
 * `dispatchQuestAction` creates a quest for the active chat's world. Kept
 * apart from `dispatch.ts` (the action router) so each file stays < 250L.
 */

import { safeResponseJson, } from "../../../utils";
import { getThrownErrorMessage, } from "../../fe-fetch";
import { apiFetch, } from "../htmx";
import { t, } from "../i18n";
import { jsonBody, } from "../json";

/** Context shape needed by command action dispatch helpers. */
export interface DispatchCtx {
  $dispatch?: (event: string, detail: Record<string, unknown>,) => void;
  connectGenerationSSE: (chatId: string,) => void;
}

/**
 * Handle 501 / error / success for generation-type command actions.
 * @param ctx
 * @param endpoint
 * @param body
 * @param label
 * @param chatId
 * @returns {Promise<void>}
 */
export async function dispatchGenerationAction(
  ctx: DispatchCtx,
  endpoint: string,
  body: Record<string, unknown>,
  label: string,
  chatId: string,
  opts: { stream?: boolean } = {},
): Promise<boolean> {
  const prompt = (body.prompt as string) ?? "";
  if (!prompt && !body.assetIds) {
    ctx.$dispatch?.("show-toast", {
      type: "warning",
      message: t("toasts.actionNoInput", { action: label.toLowerCase(), },),
    },);

    return false;
  }

  try {
    const res = await apiFetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: jsonBody(body,),
      idempotencyKey: true,
    },);

    // Give the video status panel the job id so its cancel/delay controls
    // can act on this render without a full page reload.
    if (endpoint === "/api/v1/generation/video") {
      const submitted = await safeResponseJson(res,) as { data?: { jobId?: string } };
      if (submitted === null) {
        throw new Error("Malformed JSON response",);
      }

      if (submitted.data?.jobId) {
        ctx.$dispatch?.("video-job-created", { jobId: submitted.data.jobId, },);
      }
    }

    ctx.$dispatch?.("show-toast", { type: "info", message: t("toasts.actionStarted", { action: label, },), },);
    // Image/caption POSTs never write the generation buffer — arming the
    // LLM stream here ends in a terminal "No active generation". Only
    // text-generation callers pass { stream: true }.
    if (opts.stream === true) {
      ctx.connectGenerationSSE(chatId,);
    }

    return true;
  } catch (error) {
    const status = (error as { status?: number } | null)?.status;
    if (status === 501) {
      ctx.$dispatch?.("show-toast", {
        type: "info",
        message: t("toasts.actionNotConfigured", { action: label, },),
      },);

      return false;
    }

    if (status) {
      ctx.$dispatch?.("show-toast", {
        type: "error",
        message: getThrownErrorMessage(error, t("toasts.actionFailed", { action: label.toLowerCase(), },),),
      },);

      return false;
    }

    ctx.$dispatch?.("show-toast", {
      type: "error",
      message: t("toasts.actionNetworkError", { action: label.toLowerCase(), },),
    },);

    return false;
  }
}

/**
 * Dispatch create-quest command action.
 * @param ctx
 * @param description
 * @param chatId
 * @returns {Promise<void>}
 */
export async function dispatchQuestAction(ctx: DispatchCtx, description: string, chatId: string,) {
  if (!description) {
    ctx.$dispatch?.("show-toast", { type: "warning", message: t("toasts.noQuestDescription",), },);
    return;
  }

  try {
    // Fetch chat to get world_id (backend requires /api/v1/worlds/:worldId/quests)
    let chat: Record<string, any> | null;
    try {
      const chatRes = await apiFetch(`/api/v1/chats/${chatId}`,);
      chat = await safeResponseJson(chatRes,) as Record<string, any>;
    } catch (error) {
      if ((error as { status?: number } | null)?.status) {
        ctx.$dispatch?.("show-toast", {
          type: "error",
          message: getThrownErrorMessage(error, t("toasts.failedLoadChatForQuest",),),
        },);

        return;
      }

      throw error;
    }

    if (chat === null) {
      throw new Error("Malformed JSON response",);
    }

    const worldId = chat.world_id;
    if (!worldId) {
      ctx.$dispatch?.("show-toast", {
        type: "warning",
        message: t("toasts.questsRequireWorld",),
      },);

      return;
    }

    await apiFetch(`/api/v1/worlds/${worldId}/quests`, {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: jsonBody({ chatId, description, },),
      idempotencyKey: true,
    },);

    ctx.$dispatch?.("show-toast", { type: "info", message: t("toasts.questCreated",), },);
  } catch (error) {
    const status = (error as { status?: number } | null)?.status;
    ctx.$dispatch?.("show-toast", {
      type: "error",
      message: status
        ? getThrownErrorMessage(error, t("toasts.failedCreateQuest",),)
        : t("toasts.networkErrorCreatingQuest",),
    },);
  }
}
