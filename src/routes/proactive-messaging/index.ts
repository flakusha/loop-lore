// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Proactive Messaging Routes — registration only.
 *
 * The auth helper lives in `./auth.ts` and the `/send` orchestration
 * (the only endpoint with non-trivial body) lives in
 * `./send-handler.ts`. This file owns the Elysia wiring for the
 * simpler CRUD/check/record endpoints.
 *
 * See .plan/tickets/TASK-proactive-messaging.md.
 */
import { Elysia, t, } from "elysia";
import { ProactiveMessagingService, } from "../../chat/proactive";
import type { ProactiveConfigInput, } from "../../chat/proactive/types";
import { checkChatAccess, } from "../../chat/service";
import { ErrorResponse, } from "../../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { authorizeProactiveTarget, } from "./auth";
import { chatActorQuery, chatQuery, configBody, logErr, } from "./schemas";
import type { ProactiveRouteOpts, } from "./schemas";
import { sendProactiveHandler, } from "./send-handler";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { config: { get: { body: unknown; params: {}; query: { ...; }; headers: unknown; response: { ...; }; }; }; }; } & ......}
 */
export function proactiveMessagingRoutes(opts: ProactiveRouteOpts, prefix = "/api",) {
  const svc = () => new ProactiveMessagingService(opts.database,);
  const { database, } = opts;
  const R = `${prefix}/proactive-messaging`;

  return new Elysia({ name: "proactive-messaging", },)
    // ── Get config for chat+actor ────────────────────────
    .get(`${R}/config`, async (ctx,) => {
      const { chatId, actorId, } = ctx.query;
      const auth = await authorizeProactiveTarget(database, requestAuth(ctx,), chatId, actorId,);
      if (typeof auth !== "string") { return auth; }
      try {
        const config = await svc().getConfig(chatId, actorId,);
        return jsonResponse(config,);
      } catch (error) {
        logErr("Failed to get proactive config", error,);
        return jsonError("Internal server error", 500,);
      }
    }, {
      query: chatActorQuery,
      response: { 200: t.Any(), 401: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
      detail: {
        summary: "Get proactive messaging config",
        description: "Get proactive messaging configuration for a chat+actor pair.",
        tags: ["Proactive Messaging",],
      },
    },)
    // ── List configs for chat ─────────────────────────────
    .get(`${R}/configs`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      const { chatId, } = ctx.query;
      const access = await checkChatAccess(database, chatId, userId, requestAuth(ctx,).userRole,);
      if (!access.ok) {
        return jsonError({ message: "Chat not found", status: HttpStatus.NotFound, },);
      }

      try {
        const configs = await svc().getChatConfigs(chatId,);
        return jsonResponse(configs,);
      } catch (error) {
        logErr("Failed to list proactive configs", error,);
        return jsonError("Internal server error", 500,);
      }
    }, {
      query: chatQuery,
      response: { 200: t.Any(), 401: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
      detail: {
        summary: "List proactive messaging configs",
        description: "List all proactive messaging configurations for a chat.",
        tags: ["Proactive Messaging",],
      },
    },)
    // ── Create/update config ──────────────────────────────
    .put(`${R}/config`, async (ctx,) => {
      const { chatId, actorId, } = ctx.query;
      const auth = await authorizeProactiveTarget(database, requestAuth(ctx,), chatId, actorId,);
      if (typeof auth !== "string") { return auth; }
      const body = ctx.body as ProactiveConfigInput;
      try {
        const config = await svc().upsertConfig(chatId, actorId, body,);
        return jsonResponse(config,);
      } catch (error) {
        logErr("Failed to upsert proactive config", error,);
        return jsonError("Internal server error", 500,);
      }
    }, {
      query: chatActorQuery,
      body: configBody,
      response: { 200: t.Any(), 401: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
      detail: {
        summary: "Create or update proactive messaging config",
        description: "Set proactive messaging configuration for a chat+actor pair.",
        tags: ["Proactive Messaging",],
      },
    },)
    // ── Check if should message now ───────────────────────
    .get(`${R}/check`, async (ctx,) => {
      const { chatId, actorId, } = ctx.query;
      const auth = await authorizeProactiveTarget(database, requestAuth(ctx,), chatId, actorId,);
      if (typeof auth !== "string") { return auth; }
      try {
        const result = await svc().checkShouldMessage(chatId, actorId,);
        return jsonResponse(result,);
      } catch (error) {
        logErr("Failed to check proactive messaging", error,);
        return jsonError("Internal server error", 500,);
      }
    }, {
      query: chatActorQuery,
      response: { 200: t.Any(), 401: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
      detail: {
        summary: "Check if proactive message should be sent",
        description: "Evaluate timing, quiet hours, and backoff to determine if a proactive message is due.",
        tags: ["Proactive Messaging",],
      },
    },)
    // ── Record message sent ───────────────────────────────
    .post(`${R}/record-sent`, async (ctx,) => {
      const { chatId, actorId, } = ctx.query;
      const auth = await authorizeProactiveTarget(database, requestAuth(ctx,), chatId, actorId,);
      if (typeof auth !== "string") { return auth; }
      try {
        await svc().recordSent(chatId, actorId,);
        return jsonResponse({ ok: true, },);
      } catch (error) {
        logErr("Failed to record proactive message sent", error,);
        return jsonError("Internal server error", 500,);
      }
    }, {
      query: chatActorQuery,
      response: { 200: t.Any(), 401: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
      detail: {
        summary: "Record proactive message sent",
        description: "Mark that a proactive message was sent (resets backoff counter).",
        tags: ["Proactive Messaging",],
      },
    },)
    // ── Reset backoff (user responded) ────────────────────
    .post(`${R}/reset-backoff`, async (ctx,) => {
      const { chatId, actorId, } = ctx.query;
      const auth = await authorizeProactiveTarget(database, requestAuth(ctx,), chatId, actorId,);
      if (typeof auth !== "string") { return auth; }
      try {
        await svc().resetBackoff(chatId, actorId,);
        return jsonResponse({ ok: true, },);
      } catch (error) {
        logErr("Failed to reset proactive backoff", error,);
        return jsonError("Internal server error", 500,);
      }
    }, {
      query: chatActorQuery,
      response: { 200: t.Any(), 401: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
      detail: {
        summary: "Reset proactive messaging backoff",
        description: "Reset anti-spam backoff counter (call when user responds).",
        tags: ["Proactive Messaging",],
      },
    },)
    // ── Send a proactive message (orchestration in send-handler.ts) ──
    .post(`${R}/send`, async (ctx,) => sendProactiveHandler(opts, ctx,), {
      query: chatActorQuery,
      response: {
        200: t.Any(),
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        409: ErrorResponse,
        422: ErrorResponse,
        500: ErrorResponse,
      },
      detail: {
        summary: "Send a proactive message",
        description: "Trigger a proactive message when one is due (respecting quiet hours, frequency, and backoff).",
        tags: ["Proactive Messaging",],
      },
    },)
    // ── Increment backoff (user did not respond) ─────────────
    .post(`${R}/backoff`, async (ctx,) => {
      const { chatId, actorId, } = ctx.query;
      const auth = await authorizeProactiveTarget(database, requestAuth(ctx,), chatId, actorId,);
      if (typeof auth !== "string") { return auth; }
      try {
        await svc().incrementBackoff(chatId, actorId,);
        return jsonResponse({ ok: true, },);
      } catch (error) {
        logErr("Failed to increment proactive backoff", error,);
        return jsonError("Internal server error", 500,);
      }
    }, {
      query: chatActorQuery,
      response: { 200: t.Any(), 401: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
      detail: {
        summary: "Increment proactive messaging backoff",
        description: "Increment the anti-spam backoff counter (call when the user has not responded).",
        tags: ["Proactive Messaging",],
      },
    },)
    // ── Delete config ─────────────────────────────────────
    .delete(`${R}/config`, async (ctx,) => {
      const { chatId, actorId, } = ctx.query;
      const auth = await authorizeProactiveTarget(database, requestAuth(ctx,), chatId, actorId,);
      if (typeof auth !== "string") { return auth; }
      try {
        const deleted = await svc().deleteConfig(chatId, actorId,);
        return jsonResponse({ deleted, },);
      } catch (error) {
        logErr("Failed to delete proactive config", error,);
        return jsonError("Internal server error", 500,);
      }
    }, {
      query: chatActorQuery,
      response: { 200: t.Any(), 401: ErrorResponse, 404: ErrorResponse, 422: ErrorResponse, 500: ErrorResponse, },
      detail: {
        summary: "Delete proactive messaging config",
        description: "Remove proactive messaging configuration for a chat+actor pair.",
        tags: ["Proactive Messaging",],
      },
    },);
}
