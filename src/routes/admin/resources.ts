// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 304
// Single admin route table for the provisioned-resources feature.
import { Elysia, t, } from "elysia";
import { createLogger, } from "../../logger";
import { ResourceRequestError, } from "../../resource/errors";
import {
  addInferenceResource,
  listInferenceResources,
  revokeInferenceResource,
  testInferenceResource,
} from "../../resource/external-inference";
import {
  addStorageResource,
  listStorageResources,
  revokeStorageResource,
  testStorageResource,
  verifyBackupIntegrity,
  writeBackup,
} from "../../resource/external-storage";
import { asError, } from "../../utils";
import { ErrorResponse, } from "../../validation/schemas";
import {
  AdminBackupVerifyResponse,
  AdminBackupWriteResponse,
  AdminInferenceAddResponse,
  AdminInferenceListResponse,
  AdminInferenceProbeResponse,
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
  type PermissionGuardCtx,
  requirePermissionUserId,
} from "../http-utils";
import type { AdminRouteOpts, } from "./types";

const log = createLogger().child({ module: "admin-resources-routes", },);

const Kind = t.Union([t.Literal("llm",), t.Literal("sd",), t.Literal("comfyui",),],);
const StorageKind = t.Union([t.Literal("s3",), t.Literal("webdav",),],);
const QuotaBody = t.Optional(
  t.Object({ requestsPerMinute: t.Optional(t.Number(),), tokensPerMinute: t.Optional(t.Number(),), },),
);

/**
 * Elysia inferred context omits the auth fields derive adds at runtime.
 * Cast once here; handlers stay typed.
 */
function authorize(ctx: unknown,) {
  return requirePermissionUserId(ctx as PermissionGuardCtx, "admin.system",);
}

/**
 * Admin routes for provisioned external resources.
 *
 * GET    /admin/resources/inference            — list inference endpoints
 * POST   /admin/resources/inference            — add an inference endpoint
 * DELETE /admin/resources/inference/:id       — revoke an inference endpoint
 * POST   /admin/resources/inference/:id/test  — dry-run probe (no call-out)
 * GET    /admin/resources/storage              — list storage endpoints
 * POST   /admin/resources/storage              — add a storage endpoint
 * DELETE /admin/resources/storage/:id         — revoke a storage endpoint
 * POST   /admin/resources/storage/:id/test    — dry-run probe (no call-out)
 * POST   /admin/resources/backups              — write a hash-checked backup
 * POST   /admin/resources/backups/:id/verify  — integrity check one backup
 * @param opts
 * @param prefix
 * @returns {Elysia}
 */
export function resourcesRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  const db = opts.database;
  return (
    new Elysia({ name: "admin-resources", },)
      // ── Inference: list ──────────────────────────────────
      .get(`${prefix}/admin/resources/inference`, async (ctx,) => {
        const userId = authorize(ctx,);
        if (typeof userId !== "string") { return userId; }
        return jsonResponse({ resources: await listInferenceResources(db,), },);
      }, {
        response: { 200: AdminInferenceListResponse, 401: ErrorResponse, 403: ErrorResponse, },
      },)
      // ── Inference: add ───────────────────────────────────
      .post(`${prefix}/admin/resources/inference`, async (ctx,) => {
        const userId = authorize(ctx,);
        if (typeof userId !== "string") { return userId; }
        const body = ctx.body as {
          kind: "llm" | "sd" | "comfyui";
          provider?: string;
          endpoint?: string;
          secret?: string;
          quota?: { requestsPerMinute?: number; tokensPerMinute?: number };
        };

        if (!body?.provider || !body?.endpoint || !body?.secret) {
          return jsonError({
            message: "provider, endpoint, and secret are required",
            status: HttpStatus.BadRequest,
            code: ErrorCode.BadRequest,
          },);
        }

        try {
          const quota = body.quota === undefined ? undefined : {
            requestsPerMinute: body.quota.requestsPerMinute ?? 60,
            ...(body.quota.tokensPerMinute === undefined ? {} : { tokensPerMinute: body.quota.tokensPerMinute, }),
          };

          const resource = await addInferenceResource(db, {
            ownerId: userId,
            kind: body.kind,
            provider: body.provider,
            endpoint: body.endpoint,
            secret: body.secret,
            quota,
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

          return internalError(log, "Failed to add inference resource", error,);
        }
      }, {
        body: t.Object({
          kind: Kind,
          provider: t.String(),
          endpoint: t.String(),
          secret: t.String(),
          quota: QuotaBody,
        },),
        response: {
          201: AdminInferenceAddResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          422: ErrorResponse,
          500: ErrorResponse,
        },
      },)
      // ── Inference: revoke ────────────────────────────────
      .delete(`${prefix}/admin/resources/inference/:id`, async (ctx,) => {
        const userId = authorize(ctx,);
        if (typeof userId !== "string") { return userId; }
        try {
          await revokeInferenceResource(db, ctx.params.id,);
          return jsonResponse({ revoked: ctx.params.id, },);
        } catch (error) {
          if (error instanceof ResourceRequestError && error.status === HttpStatus.NotFound) {
            return jsonError({
              message: `Resource "${ctx.params.id}" not found`,
              status: HttpStatus.NotFound,
              code: ErrorCode.NotFound,
            },);
          }

          return internalError(log, "Failed to revoke inference resource", error,);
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
      // ── Inference: test (dry-run, never calls out) ──────
      .post(`${prefix}/admin/resources/inference/:id/test`, async (ctx,) => {
        const userId = authorize(ctx,);
        if (typeof userId !== "string") { return userId; }
        return jsonResponse(await testInferenceResource(db, ctx.params.id,),);
      }, {
        response: { 200: AdminInferenceProbeResponse, 401: ErrorResponse, 403: ErrorResponse, },
      },)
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
      // ── Backups: write (hash-checked) ─────────────────────
      .post(`${prefix}/admin/resources/backups`, async (ctx,) => {
        const userId = authorize(ctx,);
        if (typeof userId !== "string") { return userId; }
        const body = ctx.body as { resourceType?: string; payload?: string; storageQuotaBytes?: number };
        if (!body?.resourceType || typeof body?.payload !== "string") {
          return jsonError({
            message: "resourceType and payload are required",
            status: HttpStatus.BadRequest,
            code: ErrorCode.BadRequest,
          },);
        }

        try {
          const backup = await writeBackup(db, {
            ownerId: userId,
            resourceType: body.resourceType,
            payload: body.payload,
            storageQuotaBytes: body.storageQuotaBytes,
          },);

          return jsonResponse({ backup, }, HttpStatus.Created,);
        } catch (error) {
          if ((error as { name?: string }).name === "QuotaExceededError") {
            return jsonError({
              message: "Storage quota exceeded",
              status: HttpStatus.InsufficientStorage,
              code: ErrorCode.InsufficientStorage,
            },);
          }

          return jsonError({
            message: asError(error,).message,
            status: HttpStatus.BadRequest,
            code: ErrorCode.BadRequest,
          },);
        }
      }, {
        body: t.Object({ resourceType: t.String(), payload: t.String(), storageQuotaBytes: t.Optional(t.Number(),), },),
        response: {
          201: AdminBackupWriteResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          422: ErrorResponse,
          507: ErrorResponse,
        },
      },)
      // ── Backups: integrity check ─────────────────────────
      .post(`${prefix}/admin/resources/backups/:id/verify`, async (ctx,) => {
        const userId = authorize(ctx,);
        if (typeof userId !== "string") { return userId; }
        try {
          const backup = await verifyBackupIntegrity(db, ctx.params.id,);
          return jsonResponse({ ok: true, backup, },);
        } catch (error) {
          if ((error as { name?: string }).name === "HashMismatchError") {
            return jsonError({
              message: asError(error,).message,
              status: HttpStatus.Conflict,
              code: ErrorCode.Conflict,
            },);
          }

          return jsonError({
            message: `Backup "${ctx.params.id}" not found`,
            status: HttpStatus.NotFound,
            code: ErrorCode.NotFound,
          },);
        }
      }, {
        response: {
          200: AdminBackupVerifyResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          409: ErrorResponse,
        },
      },)
  );
}
