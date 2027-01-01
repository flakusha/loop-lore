// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Character rig routes (kirie-style rig-manifest/v1).
 *
 * Minimal attach/get/detach surface; no painter/generation runtime.
 */

import { Elysia, t, } from "elysia";
import { requireAssetOwner, } from "../assets/controller";
import {
  attachRigManifest,
  detachRigManifest,
  getAttachedRigStatus,
  type RigServiceError,
} from "../characters/services/rig";
import { ActorIdParams, ErrorResponse, } from "../validation/schemas";
import { requireActorAccess, } from "./actor-auth";
import { HttpStatus, jsonError, jsonNoContent, jsonResponse, } from "./http-utils";
import type { ConfigHandlerOpts, } from "./http-utils/handler-context";

const RigAttachBody = t.Object({
  manifestAssetId: t.String({ minLength: 1, },),
},);

const RigManifestRef = t.Object({
  manifestAssetId: t.String(),
  manifest: t.Unknown(),
},);

const RigGetResponse = t.Object({
  rig: t.Union([RigManifestRef, t.Null(),],),
  rigStatus: t.Union([t.Literal("ok",), t.Literal("missing",), t.Literal("invalid",),],),
  manifestAssetId: t.Optional(t.String(),),
  rigError: t.Optional(t.String(),),
},);

function rigErrorResponse(err: RigServiceError,): Response {
  const status = err.code === "not_found"
    ? HttpStatus.NotFound
    : err.code === "io_error"
    ? HttpStatus.InternalServerError
    : HttpStatus.BadRequest;

  return jsonError({ message: err.message, status, },);
}

/**
 * Actor-scoped rig manifest routes.
 *
 * @param opts - Route options (database + config)
 * @param prefix - API prefix
 * @returns Elysia plugin
 */
export function characterRigRoutes(opts: ConfigHandlerOpts, prefix = "/api",) {
  const { database, config, } = opts;
  const uploadDir = config.assets?.uploadDir ?? "";

  return new Elysia({ name: "character-rig", },)
    .get(
      `${prefix}/actors/:actorId/rig`,
      async (ctx,) => {
        const userId = await requireActorAccess(ctx, database,);
        if (userId instanceof Response) { return userId; }

        const status = await getAttachedRigStatus(database, ctx.params.actorId, uploadDir,);
        if (status.status === "ok") {
          return jsonResponse({ rig: status.rig, rigStatus: "ok", manifestAssetId: status.rig.manifestAssetId, },);
        }

        if (status.status === "invalid") {
          return jsonResponse({
            rig: null,
            rigStatus: "invalid",
            manifestAssetId: status.manifestAssetId,
            rigError: status.error,
          },);
        }

        return jsonResponse({ rig: null, rigStatus: "missing", },);
      },
      {
        params: ActorIdParams,
        response: {
          200: RigGetResponse,
          401: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Get actor rig manifest",
          description: "Returns the attached rig manifest (or null when none is attached).",
          tags: ["Character Avatars",],
        },
      },
    )
    .put(
      `${prefix}/actors/:actorId/rig`,
      async (ctx,) => {
        const userId = await requireActorAccess(ctx, database,);
        if (userId instanceof Response) { return userId; }

        const manifestAssetId = (ctx.body as { manifestAssetId: string }).manifestAssetId;
        const ownedAsset = await requireAssetOwner(database, manifestAssetId, userId,);
        if (ownedAsset instanceof Response) { return ownedAsset; }

        const attached = await attachRigManifest(database, ctx.params.actorId, ownedAsset, uploadDir,);
        if (!attached.ok) { return rigErrorResponse(attached.error,); }

        return jsonResponse({
          rig: attached.value,
          rigStatus: "ok",
          manifestAssetId: attached.value.manifestAssetId,
        },);
      },
      {
        params: ActorIdParams,
        body: RigAttachBody,
        response: {
          200: RigGetResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
          500: ErrorResponse,
        },
        detail: {
          summary: "Attach actor rig manifest",
          description: "Validates and attaches a rig-manifest/v1 JSON asset to an actor.",
          tags: ["Character Avatars",],
        },
      },
    )
    .delete(
      `${prefix}/actors/:actorId/rig`,
      async (ctx,) => {
        const userId = await requireActorAccess(ctx, database,);
        if (userId instanceof Response) { return userId; }

        await detachRigManifest(database, ctx.params.actorId,);
        return jsonNoContent();
      },
      {
        params: ActorIdParams,
        response: {
          204: t.Void(),
          401: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Detach actor rig manifest",
          description: "Removes the rig manifest link from an actor.",
          tags: ["Character Avatars",],
        },
      },
    );
}
