// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Frontend handlers for the impersonate actions: toggle impersonation on or
 * off, and select a character participant to impersonate by display name.
 */
import { safeResponseJson, } from "../../../utils";
import { apiFetch, } from "../htmx";
import { t, } from "../i18n";
import { jsonBody, } from "../json";
import type { ChatState, } from "../types";
import type { DispatchCtx, } from "./generation-helpers";

export type ImpersonateActionHandler = (
  ctx: DispatchCtx & Partial<ChatState>,
  payload: Record<string, unknown> | null,
  chatId: string,
) => Promise<void> | void;

export const impersonateActionHandlers: Record<string, ImpersonateActionHandler> = {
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
};
