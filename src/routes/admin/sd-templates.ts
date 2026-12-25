// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { requirePermission, } from "../../middleware/permissions";
import { jsonParseOr, jsonStringifyOr, } from "../../utils";
import { AdminTemplateUpdateBody, ErrorResponse, } from "../../validation/schemas";
import {
  ErrorCode,
  extractAuth,
  HttpStatus,
  jsonError,
  jsonNoContent,
  jsonResponse,
  requireUserId,
} from "../http-utils";
import type { AdminRouteOpts, } from "./types";

/**
 * Create body for the `sd.templates` blob. The id is declared here — the
 * generic AdminTemplateCreateBody has no id field, so Elysia cleaned the
 * property off before the handler read it and every create landed under
 * the `undefined` key.
 */
const SdTemplateCreateBody = t.Object({
  id: t.String({ minLength: 1, maxLength: 255, },),
  name: t.String({ minLength: 1, maxLength: 255, },),
  content: t.String({ minLength: 1, maxLength: 20_000, },),
  description: t.Optional(t.String({ maxLength: 5000, },),),
},);

// SD image-model prompt templates. Mounted under /api/admin/sd-templates to
// avoid collision with the prompt-template-profiles module at
// /api/admin/templates (src/routes/admin-templates/).

async function loadProfiles(database: AdminRouteOpts["database"],) {
  const row = await database
    .selectFrom("system_config",)
    .select("value",)
    .where("key", "=", "sd.templates",)
    .executeTakeFirst();

  return row ? (jsonParseOr(row.value, {},) as Record<string, unknown>) : {};
}

async function saveProfiles(database: AdminRouteOpts["database"], profiles: Record<string, unknown>,) {
  await database
    .insertInto("system_config",)
    .values({
      key: "sd.templates",
      value: jsonStringifyOr(profiles,),
      description: "SD image model prompt templates",
    },)
    .onConflict((oc,) =>
      oc.column("key",).doUpdateSet({
        value: jsonStringifyOr(profiles,),
        updated_at: new Date().toISOString(),
      },)
    )
    .execute();
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { admin: { "sd-templates": { ...; }; }; }; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function sdTemplatesRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  const guard = requirePermission("admin.settings",);
  return (
    new Elysia({ name: "admin-sd-templates", },)
      // ── SD template management (gated by admin.settings) ───────
      .guard({ beforeHandle: guard, }, (app,) =>
        app
          .get(`${prefix}/admin/sd-templates`, async (ctx,) => {
            const userId = requireUserId(ctx,);
            if (typeof userId !== "string") { return userId; }
            extractAuth(ctx,);
            const profiles = await loadProfiles(opts.database,);
            return jsonResponse(profiles,);
          }, {
            response: {
              200: t.Any(),
              401: ErrorResponse,
              403: ErrorResponse,
            },
          },)
          .put(
            `${prefix}/admin/sd-templates/:id`,
            async (ctx,) => {
              const userId = requireUserId(ctx,);
              if (typeof userId !== "string") { return userId; }
              extractAuth(ctx,);
              const { id, } = ctx.params as { id: string };
              const update = ctx.body as Record<string, unknown>;
              const profiles = await loadProfiles(opts.database,);
              if (!profiles[id]) {
                return jsonError({
                  message: "Template not found",
                  status: HttpStatus.NotFound,
                  code: ErrorCode.NotFound,
                },);
              }

              profiles[id] = { ...profiles[id], ...update, id, };
              await saveProfiles(opts.database, profiles,);
              return jsonResponse(profiles[id],);
            },
            {
              body: AdminTemplateUpdateBody,
              response: {
                200: t.Any(),
                401: ErrorResponse,
                403: ErrorResponse,
                404: ErrorResponse,
                422: ErrorResponse,
              },
            },
          )
          .post(
            `${prefix}/admin/sd-templates`,
            async (ctx,) => {
              const userId = requireUserId(ctx,);
              if (typeof userId !== "string") { return userId; }
              extractAuth(ctx,);
              const profile = ctx.body as Record<string, unknown>;
              const id = profile.id as string;
              const profiles = await loadProfiles(opts.database,);
              if (profiles[id]) {
                return jsonError({
                  message: "Template already exists",
                  status: HttpStatus.BadRequest,
                  code: ErrorCode.BadRequest,
                },);
              }

              profiles[id] = profile;
              await saveProfiles(opts.database, profiles,);
              return jsonResponse(profile,);
            },
            {
              body: SdTemplateCreateBody,
              response: {
                200: t.Any(),
                400: ErrorResponse,
                401: ErrorResponse,
                403: ErrorResponse,
                422: ErrorResponse,
              },
            },
          )
          .delete(`${prefix}/admin/sd-templates/:id`, async (ctx,) => {
            const userId = requireUserId(ctx,);
            if (typeof userId !== "string") { return userId; }
            extractAuth(ctx,);
            const { id, } = ctx.params as { id: string };
            const profiles = await loadProfiles(opts.database,);
            if (!profiles[id]) {
              return jsonError({
                message: "Template not found",
                status: HttpStatus.NotFound,
                code: ErrorCode.NotFound,
              },);
            }

            delete profiles[id];
            await saveProfiles(opts.database, profiles,);
            return jsonNoContent();
          }, {
            response: {
              204: t.Void(),
              401: ErrorResponse,
              403: ErrorResponse,
              404: ErrorResponse,
            },
          },),)
  );
}
