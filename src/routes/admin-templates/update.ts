// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { BUILTIN_PROFILES, type DetailLevel, type SdGenMode, } from "../../generation/prompt-templates";
import { ErrorResponse, } from "../../validation/schemas";
import {
  ErrorCode,
  HttpStatus,
  internalError,
  jsonError,
  jsonResponse,
  withPermissionAuth,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { loadStoredTemplates, log, mergeProfiles, saveStoredTemplates, } from "./shared";

/**
 * @param opts
 * @param opts.database
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { admin: { templates: { ...; }; }; }; } & { ...; }, { ...; }, { ...; }>}
 */
export function updateRoutes(opts: { database: Kysely<DB> }, prefix = "/api",) {
  const { database, } = opts;

  return (
    new Elysia({ name: "admin-templates-update", },)
      // ── Update template text for a profile ────────────────
      .put(
        `${prefix}/admin/templates/:id`,
        async (ctx,) => {
          try {
            return await withPermissionAuth(requestAuth(ctx,), "admin.settings", async () => {
              const { id, } = ctx.params as { id: string };
              const body = ctx.body as {
                detail?: DetailLevel;
                mode?: SdGenMode;
                template?: string;
              };

              if (!body.detail || !body.mode || !body.template) {
                return jsonError({
                  message: "detail, mode, and template are required",
                  status: HttpStatus.BadRequest,
                },);
              }

              const VALID_DETAIL_LEVELS = ["instant", "balanced", "detailed",] as const;
              const VALID_SD_GEN_MODES = [
                "yourself",
                "face",
                "me",
                "scene",
                "last",
                "raw_last",
                "background",
                "free",
              ] as const;

              if (!VALID_DETAIL_LEVELS.includes(body.detail as any,)) {
                return jsonError({
                  message: "Invalid detail level",
                  status: HttpStatus.BadRequest,
                  code: ErrorCode.BadRequest,
                },);
              }

              if (!VALID_SD_GEN_MODES.includes(body.mode as any,)) {
                return jsonError({
                  message: "Invalid sd_gen mode",
                  status: HttpStatus.BadRequest,
                  code: ErrorCode.BadRequest,
                },);
              }

              const stored = await loadStoredTemplates(database,);
              const merged = mergeProfiles(BUILTIN_PROFILES, stored.profiles,);
              const existing = merged[id];

              if (!existing) {
                return jsonError({ message: "Profile not found", status: HttpStatus.NotFound, },);
              }

              // Deep clone the profile
              const updated = structuredClone(existing,);

              // Ensure template structure exists
              if (!updated.templates) {
                updated.templates = {} as Record<DetailLevel, any>;
              }

              if (!updated.templates[body.detail]) {
                (updated.templates as any)[body.detail] = {};
              }

              (updated.templates as any)[body.detail][body.mode] = body.template;

              // Store as custom (even for builtin overrides)
              stored.profiles[id] = updated;
              await saveStoredTemplates(database, stored,);

              log().info(`Template updated: ${id}/${body.detail}/${body.mode}`,);
              return jsonResponse({ ok: true, profileId: id, },);
            },);
          } catch (error) {
            return internalError(log(), "Update template profile failed", error,);
          }
        },
        {
          response: {
            200: t.Object({ ok: t.Boolean(), profileId: t.String(), },),
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            500: ErrorResponse,
          },
        },
      )
      // ── Update model defaults for a profile ───────────────
      .put(
        `${prefix}/admin/templates/:id/defaults`,
        async (ctx,) => {
          try {
            return await withPermissionAuth(requestAuth(ctx,), "admin.settings", async () => {
              const { id, } = ctx.params as { id: string };
              const body = ctx.body as {
                cfgScale?: number;
                steps?: number;
                sampler?: string;
                scheduler?: string;
                clipSkip?: number;
                maxTokenHint?: number;
              };

              const stored = await loadStoredTemplates(database,);
              const merged = mergeProfiles(BUILTIN_PROFILES, stored.profiles,);
              const existing = merged[id];

              if (!existing) {
                return jsonError({ message: "Profile not found", status: HttpStatus.NotFound, },);
              }

              const updated = structuredClone(existing,);

              if (body.cfgScale !== undefined) { updated.defaults.cfgScale = body.cfgScale; }
              if (body.steps !== undefined) { updated.defaults.steps = body.steps; }
              if (body.sampler !== undefined) { updated.defaults.sampler = body.sampler; }
              if (body.scheduler !== undefined) { updated.defaults.scheduler = body.scheduler; }
              if (body.clipSkip !== undefined) { updated.defaults.clipSkip = body.clipSkip; }
              if (body.maxTokenHint !== undefined) { updated.maxTokenHint = body.maxTokenHint; }

              stored.profiles[id] = updated;
              await saveStoredTemplates(database, stored,);

              log().info(`Model defaults updated: ${id}`,);
              return jsonResponse({ ok: true, profileId: id, },);
            },);
          } catch (error) {
            return internalError(log(), "Update template profile failed", error,);
          }
        },
        {
          response: {
            200: t.Object({ ok: t.Boolean(), profileId: t.String(), },),
            400: ErrorResponse,
            401: ErrorResponse,
            403: ErrorResponse,
            404: ErrorResponse,
            500: ErrorResponse,
          },
        },
      )
  );
}
