// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Face-anchor suggestion route: GET /assets/:id/face-anchor.
 *
 * Owner-scoped, read-only. Returns `{x, y, source}` in 0..1 from the
 * configured vision model, or an explicit `{unavailable: true, error}` when
 * no model/integration is configured or the model saw no face. The detector
 * is injectable so route tests never touch a provider or the network.
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { getAsset, } from "../assets/service";
import type { AssetRecord, } from "../assets/service";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { detectFaceAnchor, type FaceAnchorResult, } from "../generation/face-anchor";
import { ErrorResponse, } from "../validation/schemas";
import { jsonResponse, notFoundResponse, requireUserId, } from "./http-utils";
import type { ConfigHandlerOpts, } from "./http-utils/handler-context";
import { HttpStatus, } from "./http-utils/status";

const FaceAnchorSuggestionResponse = t.Object({
  x: t.Number(),
  y: t.Number(),
  source: t.String(),
},);

const FaceAnchorUnavailableResponse = t.Object({
  unavailable: t.Literal(true,),
  error: t.String(),
},);

/** Injectable detector seam (defaults to the vision-model implementation). */
export type FaceAnchorDetector = (opts: {
  database: Kysely<DB>;
  config: Config;
  asset: AssetRecord;
},) => Promise<FaceAnchorResult>;

/**
 * @param opts - Database/config handler options.
 * @param prefix - Route prefix (default `/api`).
 * @param detect - Detector seam for tests.
 * @returns {Elysia} Face-anchor suggestion route.
 */
export function assetFaceAnchorRoutes(
  opts: ConfigHandlerOpts,
  prefix = "/api",
  detect: FaceAnchorDetector = detectFaceAnchor,
): Elysia {
  const { database, config, } = opts;
  return new Elysia({ name: "asset-face-anchor", },)
    .get(`${prefix}/assets/:id/face-anchor`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }
      if (!config.assets.enabled) { return notFoundResponse("Asset system is disabled",); }

      const asset = await getAsset(database, ctx.params.id,);
      if (!asset || asset.owner_id !== userId) { return notFoundResponse("Asset not found",); }

      const result = await detect({ database, config, asset, },);
      switch (result.status) {
        case "ok":
          return jsonResponse(result.suggestion,);
        case "no-face":
          return jsonResponse({ unavailable: true, error: "No face detected", }, HttpStatus.UnprocessableEntity,);
        case "unavailable":
          return jsonResponse({ unavailable: true, error: result.reason, }, HttpStatus.ServiceUnavailable,);
      }
    }, {
      response: {
        200: FaceAnchorSuggestionResponse,
        401: ErrorResponse,
        404: ErrorResponse,
        422: FaceAnchorUnavailableResponse,
        503: FaceAnchorUnavailableResponse,
      },
    },);
}
