// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Single admin route table for the provisioned-resources feature (storage endpoints).
import { Elysia, t, } from "elysia";
import { createLogger, } from "../../logger";
import { ResourceRequestError, } from "../../resource/errors";
import {
  addStorageResource,
  listStorageResources,
  revokeStorageResource,
  testStorageResource,
} from "../../resource/external-storage";
import { ErrorResponse, } from "../../validation/schemas";
import {
  AdminStorageAddResponse,
  AdminStorageListResponse,
  AdminStorageProbeResponse,
} from "../../validation/schemas/responses";
import {
  ErrorCode,
  HttpStatus,
  internalError,
  jsonError,
  jsonResponse,
} from "../http-utils";
import { authorize, } from "./resources-helpers";
import type { AdminRouteOpts, } from "./types";

const log = createLogger().child({ module: "admin-resources-routes", },);

const StorageKind = t.Union([t.Literal("s3",), t.Literal("webdav",),],);

/**
 * Storage endpoint sub-router for the provisioned-resources admin surface.
 * @param opts
 * @param prefix
 * @returns {Elysia}
 */
export function storageResourcesRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  const db = opts.database;
  return (
    new Elysia({ name: "admin-resources-storage", },)
      // ── Storage: list ────────────────────────────────────
      .get(`${prefix}/admin/resources/storage`, async (ctx,) => {
        const userId = authorize(ctx,);
        if (typeof userId !== "string") { return userId; }
        return jsonResponse({ resources: await listStorageResources(db,), },);
      }, {
        response: { 200: AdminStorageListResponse, 401: ErrorResponse, 403: ErrorResponse, },
      },)
      // ── Storage: add ─────────────────────────────────────
      .post(`${prefix}/admin/resources/storage`, async (ctx,) => {
        const userId = authorize(ctx,);
        if (typeof userId !== "string") { return userId; }
        const body = ctx.body as {
          kind: "s3" | "webdav";
          endpoint?: string;
          secret?: string;
          storageQuotaBytes?: number;
        };

        if (!body?.endpoint || !body?.secret) {
          return jsonError({
            message: "endpoint and secret are required",
            status: HttpStatus.BadRequest,
            code: ErrorCode.BadRequest,
          },);
        }

        try {
          const resource = await addStorageResource(db, {
            ownerId: userId,
            kind: body.kind,
            endpoint: body.endpoint,
            secret: body.secret,
            storageQuotaBytes: body.storageQuotaBytes,
          },);

          return jsonResponse({ resource, }, HttpStatus.Created,);
        } catch (error) {
          if (error instanceof ResourceRequestError) {
            return jsonError({
              message: error.message,
              status: HttpStatus.BadRequest,
              code: ErrorCode.BadRequest,
            },);
          }

          return internalError(log, "Failed to add storage resource", error,);
        }
      }, {
        body: t.Object({
          kind: StorageKind,
          endpoint: t.String(),
          secret: t.String(),
          storageQuotaBytes: t.Optional(t.Number(),),
        },),
        response: {
          201: AdminStorageAddResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          422: ErrorResponse,
          500: ErrorResponse,
        },
      },)
      // ── Storage: revoke ──────────────────────────────────
      .delete(`${prefix}/admin/resources/storage/:id`, async (ctx,) => {
        const userId = authorize(ctx,);
        if (typeof userId !== "string") { return userId; }
        try {
          await revokeStorageResource(db, ctx.params.id,);
          return jsonResponse({ revoked: ctx.params.id, },);
        } catch (error) {
          if (error instanceof ResourceRequestError && error.status === HttpStatus.NotFound) {
            return jsonError({
              message: `Resource "${ctx.params.id}" not found`,
              status: HttpStatus.NotFound,
              code: ErrorCode.NotFound,
            },);
          }

          return internalError(log, "Failed to revoke storage resource", error,);
        }
      }, {
        response: {
          200: t.Object({ revoked: t.String(), },),
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          500: ErrorResponse,
        },
      },)
      // ── Storage: test (dry-run, never calls out) ─────────
      .post(`${prefix}/admin/resources/storage/:id/test`, async (ctx,) => {
        const userId = authorize(ctx,);
        if (typeof userId !== "string") { return userId; }
        return jsonResponse(await testStorageResource(db, ctx.params.id,),);
      }, {
        response: { 200: AdminStorageProbeResponse, 401: ErrorResponse, 403: ErrorResponse, },
      },)
  );
}
