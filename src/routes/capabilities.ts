// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Upload Capabilities Endpoint
 *
 * GET /api/v1/capabilities — Serves the effective attachment limits a
 * signed-in chat user's composer pre-checks against (per-file upload size
 * and per-message attachment count). Requires authentication like sibling
 * chat surfaces; the payload exposes ONLY these two limit numbers — no
 * other admin config. `maxUploadBytes` is the hot-applied runtime value
 * (admin `max_upload_size_bytes` overrides are reflected, see
 * src/config/hot-apply.ts), `maxAttachmentsPerMessage` comes from the
 * message-create schema constant.
 */
import { Elysia, t, } from "elysia";
import { ASSETS_DEFAULTS, } from "../config/sections/assets";
import { ErrorResponse, } from "../validation/schemas";
import { MAX_MESSAGE_ATTACHMENTS, } from "../validation/schemas/messages";
import { API_META, requireUserId, } from "./http-utils";
import { conditionalJsonResponse, } from "./http-utils/conditional-response";
import type { ConfigHandlerOpts, } from "./http-utils/handler-context";

/**
 * @param opts
 * @param opts.config
 * @param prefix
 * @returns {Elysia}
 */
export function capabilitiesRoutes(opts: ConfigHandlerOpts, prefix = "/api",): Elysia {
  return new Elysia({ name: "capabilities", },).get(
    `${prefix}/capabilities`,
    async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }

      // Instance-wide limits, identical for every signed-in user — safe to
      // cache briefly, but scoped to the client (auth-gated response).
      return conditionalJsonResponse(ctx.request, {
        maxUploadBytes: opts.config.assets?.maxFileSize ?? ASSETS_DEFAULTS.maxFileSize,
        maxAttachmentsPerMessage: MAX_MESSAGE_ATTACHMENTS,
        meta: API_META,
      }, { cacheControl: "private, max-age=300", },);
    },
    {
      response: {
        200: t.Object({
          maxUploadBytes: t.Number(),
          maxAttachmentsPerMessage: t.Number(),
        },),
        401: ErrorResponse,
      },
      detail: {
        summary: "Get upload capabilities",
        description:
          "Effective attachment limits for the composer: per-file upload size and per-message attachment count.",
        tags: ["System",],
      },
    },
  );
}
