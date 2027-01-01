// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import {
  clearModelRoleOverride,
  getModelRoleOverrides,
  type ModelRole,
  ModelRoleOverrideError,
  resolveAllModelRoles,
  setModelRoleOverride,
  VALID_ROLES,
} from "../../admin/model-roles";
import { getLogger, type Logger, } from "../../logger";
import {
  AdminModelRoleOverrideBody,
  ErrorResponse,
  SuccessResponse,
} from "../../validation/schemas";
import {
  ErrorCode,
  HttpStatus,
  internalError,
  jsonError,
  jsonNoContent,
  jsonResponse,
  requirePermissionUserId,
  withPermissionAuth,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { AdminRouteOpts, } from "./types";

const log = (): Logger => getLogger().child({ module: "admin-model-roles", },);

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { admin: { "model-roles": { ...; }; }; }; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function modelRolesRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  return (
    new Elysia({ name: "admin-model-roles", },)
      // ── Model role overrides ───────────────────────────────
      .get(`${prefix}/admin/model-roles`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const resolved = await resolveAllModelRoles(opts.config, opts.database,);
        const overrides = await getModelRoleOverrides(opts.database,);

        return jsonResponse({
          roles: resolved,
          overrides,
          validRoles: VALID_ROLES,
          autorouteScenario: opts.config.generation?.autorouteScenario ?? null,
        },);
      }, {
        response: {
          200: t.Object(
            {
              roles: t.Array(t.Any(),),
              overrides: t.Record(
                t.String(),
                t.Object(
                  {
                    provider: t.String(),
                    model: t.String(),
                    temperature: t.Union([t.Number(), t.Null(),],),
                    maxTokens: t.Union([t.Number(), t.Null(),],),
                  },
                ),
              ),
              validRoles: t.Array(t.String(),),
              autorouteScenario: t.Union([t.String(), t.Null(),],),
            },
          ),
          401: ErrorResponse,
          403: ErrorResponse,
        },
      },)
      .get(`${prefix}/admin/model-roles/:role`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const role = ctx.params.role as string;
        if (!(VALID_ROLES as readonly string[]).includes(role,)) {
          return jsonError({
            message: `Invalid role: "${role}". Must be one of: ${VALID_ROLES.join(", ",)}`,
            status: HttpStatus.BadRequest,
            code: ErrorCode.BadRequest,
          },);
        }

        const resolved = await resolveAllModelRoles(opts.config, opts.database,);
        const roleConfig = resolved.find((r,) => r.role === role) ?? null;
        return jsonResponse({ role, config: roleConfig, },);
      }, {
        response: {
          200: t.Object({ role: t.String(), config: t.Any(), },),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
        },
      },)
      .put(
        `${prefix}/admin/model-roles/:role`,
        async (ctx,) => {
          return withPermissionAuth(requestAuth(ctx,), "admin.system", async () => {
            const role = ctx.params.role as string;
            if (!(VALID_ROLES as readonly string[]).includes(role,)) {
              return jsonError({
                message: `Invalid role: "${role}". Must be one of: ${VALID_ROLES.join(", ",)}`,
                status: HttpStatus.BadRequest,
                code: ErrorCode.BadRequest,
              },);
            }

            const { provider, model, temperature, maxTokens, } = ctx.body as {
              provider: string;
              model: string;
              temperature?: number | null;
              maxTokens?: number | null;
            };

            try {
              await setModelRoleOverride(role as ModelRole, provider, model, opts.database, {
                temperature,
                maxTokens,
              },);

              return jsonResponse({ ok: true, },);
            } catch (error) {
              if (error instanceof ModelRoleOverrideError) {
                return jsonError({
                  message: error.message,
                  status: HttpStatus.BadRequest,
                  code: ErrorCode.BadRequest,
                },);
              }

              return internalError(log(), "Failed to set model role override", error,);
            }
          },);
        },
        {
          body: AdminModelRoleOverrideBody,
          response: {
            200: SuccessResponse,
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            422: ErrorResponse,
            500: ErrorResponse,
          },
        },
      )
      .delete(`${prefix}/admin/model-roles/:role`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const role = ctx.params.role as string;
        if (!(VALID_ROLES as readonly string[]).includes(role,)) {
          return jsonError({
            message: `Invalid role: "${role}". Must be one of: ${VALID_ROLES.join(", ",)}`,
            status: HttpStatus.BadRequest,
            code: ErrorCode.BadRequest,
          },);
        }

        const deleted = await clearModelRoleOverride(role as ModelRole, opts.database,);
        if (!deleted) {
          return jsonError({
            message: `No model role override for role: "${role}"`,
            status: HttpStatus.NotFound,
            code: ErrorCode.NotFound,
          },);
        }

        return jsonNoContent();
      }, {
        response: {
          204: t.Void(),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },)
  );
}
