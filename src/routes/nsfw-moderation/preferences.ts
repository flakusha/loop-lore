// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NSFW Moderation — user preferences routes.
 */
import { Elysia, } from "elysia";
import { NsfwModerationService, } from "../../nsfw/moderation-service";
import type { NsfwUserPrefs, } from "../../nsfw/moderation-service/types";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { jsonError, jsonResponse, } from "../http-utils";
import {
  moderationServerError,
  requireOwnOrAdmin,
  updatePrefsBody,
  userIdParam,
} from "./shared";
import type { HandlerOpts, } from "./types";

/**
 * Preferences as they look for a user who never configured NSFW — mirrors
 * the lazy-create defaults of `getOrCreateOwn` WITHOUT materialising a row:
 * a read path must not create phantom rows (the settings page fetches this
 * on every visit; 404 here used to surface as a console error).
 * BUG-bug-nsfw-preferences-get-404-for-unconfigured-user.
 * @param userId
 */
function defaultPrefs(userId: string,): NsfwUserPrefs {
  const now = new Date().toISOString();
  return {
    id: "",
    userId,
    nsfwEnabled: true,
    maxRating: "nsfw_mild",
    accessStatus: "clear",
    shadowNsfw: false,
    nsfwBlurMedia: false,
    blockReason: null,
    bannedAt: null,
    bannedBy: null,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { nsfw: { moderation: { ...; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function preferencesRoutes(opts: HandlerOpts, prefix = "/api",) {
  const svc = new NsfwModerationService(opts.database,);

  return (
    new Elysia({ name: "nsfw-moderation-preferences", },)
      // Registered before the routes: Elysia 1.4 scopes onError to routes
      // registered after it. Validation failures (e.g. an unknown maxRating)
      // are client errors and answer 400 instead of the app-global 422.
      .onError(({ code, set, },) => {
        if (code !== "VALIDATION") { return; }
        set.status = 400;
        return jsonError("Invalid NSFW preferences", 400,);
      },)
      .get(`${prefix}/nsfw/moderation/preferences/:userId`, async (ctx,) => {
        const auth = requireOwnOrAdmin(ctx, ctx.params.userId,);
        if (typeof auth !== "string") { return auth; }
        try {
          const prefs = (await svc.getPreferences(ctx.params.userId,)) ?? defaultPrefs(ctx.params.userId,);
          return jsonResponse({ ...SuccessResponse, data: prefs, },);
        } catch (error: unknown) {
          return moderationServerError("get NSFW preferences failed", error,);
        }
      }, {
        params: userIdParam,
        response: {
          200: SuccessResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          500: ErrorResponse,
        },
      },)
      .put(`${prefix}/nsfw/moderation/preferences/:userId`, async (ctx,) => {
        const auth = requireOwnOrAdmin(ctx, ctx.params.userId,);
        if (typeof auth !== "string") { return auth; }
        try {
          const prefs = await svc.updatePreferences(ctx.params.userId, ctx.body,);
          return jsonResponse({ ...SuccessResponse, data: prefs, },);
        } catch (error: unknown) {
          return moderationServerError("update NSFW preferences failed", error,);
        }
      }, {
        params: userIdParam,
        body: updatePrefsBody,
        response: {
          200: SuccessResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          500: ErrorResponse,
        },
      },)
  );
}
