// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import {
  createChatSetupTemplate,
  deleteChatSetupTemplate,
  listChatSetupTemplates,
  updateChatSetupTemplate,
} from "../../chat/service";
import { can, } from "../../users/permissions";
import { jsonParseOr, } from "../../utils";
import {
  ChatSetupTemplateCreateBody,
  ChatSetupTemplateUpdateBody,
  ErrorResponse,
} from "../../validation/schemas";
import {
  forbiddenResponse as forbidden,
  HttpStatus,
  jsonCreated,
  jsonError,
  jsonNoContent,
  jsonResponse,
  notFoundResponse as notFound,
  requireUserId,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { HandlerOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { "chat-setup-templates": { ...; }; }; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function templatesRoutes(opts: HandlerOpts, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "chats-templates", },)
      .get(
        `${prefix}/chat-setup-templates`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const templates = await listChatSetupTemplates(database,);
          const payload = Array.from(templates, (tmpl,) => ({
            id: tmpl.id,
            slug: tmpl.slug,
            name: tmpl.name,
            description: tmpl.description,
            mode: tmpl.mode,
            turnStrategy: tmpl.turn_strategy,
            worldId: tmpl.world_id,
            gmConfig: tmpl.gm_config ? jsonParseOr(tmpl.gm_config, {},) : null,
            visualNovel:
              jsonParseOr<Record<string, unknown>>(tmpl.gm_config ?? "{}", {},).renderingOverride === "visual_novel",
            features: tmpl.features ?? [],
            visibility: tmpl.visibility ?? null,
          }),);

          return jsonResponse(payload,);
        },
        {
          response: {
            200: t.Array(t.Object({
              id: t.String(),
              slug: t.String(),
              name: t.String(),
              description: t.Nullable(t.String(),),
              mode: t.Nullable(t.String(),),
              turnStrategy: t.Nullable(t.String(),),
              worldId: t.Nullable(t.String(),),
              gmConfig: t.Union([t.Record(t.String(), t.Any(),), t.Null(),],),
              visualNovel: t.Boolean(),
              features: t.Array(t.String(),),
              visibility: t.Nullable(t.String(),),
            },),),
            401: ErrorResponse,
          },
        },
      )
      .post(
        `${prefix}/chat-setup-templates`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          if (!can(requestAuth(ctx,).userRole, "admin.settings",)) {
            return forbidden(
              (ctx as { t?: (key: string, params?: Record<string, unknown>,) => string }).t?.("errors.forbidden",) ??
                "Forbidden",
            );
          }

          const body = ctx.body as typeof ChatSetupTemplateCreateBody.static;
          const result = await createChatSetupTemplate(database, {
            slug: body.slug,
            name: body.name,
            description: body.description ?? null,
            mode: body.mode ?? null,
            turnStrategy: body.turnStrategy ?? null,
            worldId: body.worldId ?? null,
            gmConfig: body.gmConfig ?? null,
            renderingOverride: body.renderingOverride ?? null,
            features: body.features ?? null,
            visibility: body.visibility ?? null,
          },);

          if (!result.ok) {
            if (result.code === "conflict") {
              return jsonError({ message: result.message, status: HttpStatus.Conflict, },);
            }

            return jsonError({ message: result.message, status: HttpStatus.BadRequest, },);
          }

          return jsonCreated(result.template,);
        },
        {
          body: ChatSetupTemplateCreateBody,
          response: {
            201: t.Object({
              id: t.String(),
              slug: t.String(),
              name: t.String(),
              description: t.Nullable(t.String(),),
              mode: t.Nullable(t.String(),),
              turn_strategy: t.Nullable(t.String(),),
              world_id: t.Nullable(t.String(),),
              gm_config: t.Nullable(t.String(),),
              features: t.Union([t.Array(t.String(),), t.Null(),],),
              visibility: t.Nullable(t.String(),),
            },),
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            409: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
      .put(
        `${prefix}/chat-setup-templates/:templateId`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          if (!can(requestAuth(ctx,).userRole, "admin.settings",)) {
            return forbidden(
              (ctx as { t?: (key: string, params?: Record<string, unknown>,) => string }).t?.("errors.forbidden",) ??
                "Forbidden",
            );
          }

          const body = ctx.body as typeof ChatSetupTemplateUpdateBody.static | undefined;
          const result = await updateChatSetupTemplate(database, ctx.params.templateId, {
            name: body?.name,
            description: body?.description,
            mode: body?.mode,
            turnStrategy: body?.turnStrategy,
            worldId: body?.worldId,
            gmConfig: body?.gmConfig,
            renderingOverride: (body ?? {}).renderingOverride ?? null,
            features: body?.features,
            visibility: body?.visibility,
          },);

          if (!result.ok) {
            if (result.code === "not_found") { return notFound("Template not found",); }
            return jsonError({ message: result.message, status: HttpStatus.BadRequest, },);
          }

          return jsonResponse(result.template,);
        },
        {
          params: t.Object({ templateId: t.String(), },),
          body: ChatSetupTemplateUpdateBody,
          response: {
            200: t.Object({
              id: t.String(),
              slug: t.String(),
              name: t.String(),
              description: t.Nullable(t.String(),),
              mode: t.Nullable(t.String(),),
              turn_strategy: t.Nullable(t.String(),),
              world_id: t.Nullable(t.String(),),
              gm_config: t.Nullable(t.String(),),
              features: t.Union([t.Array(t.String(),), t.Null(),],),
              visibility: t.Nullable(t.String(),),
            },),
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
      .delete(
        `${prefix}/chat-setup-templates/:templateId`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          if (!can(requestAuth(ctx,).userRole, "admin.settings",)) {
            return forbidden(
              (ctx as { t?: (key: string, params?: Record<string, unknown>,) => string }).t?.("errors.forbidden",) ??
                "Forbidden",
            );
          }

          const result = await deleteChatSetupTemplate(database, ctx.params.templateId,);
          if (!result.ok) {
            if (result.code === "not_found") { return notFound("Template not found",); }
            return jsonError({ message: result.message, status: HttpStatus.BadRequest, },);
          }

          return jsonNoContent();
        },
        {
          params: t.Object({ templateId: t.String(), },),
          response: {
            204: t.Void(),
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },
      )
  );
}
