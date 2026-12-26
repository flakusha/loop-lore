// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { dump as yamlDump, } from "js-yaml";
import {
  decorateConfigEntry,
  deleteConfig,
  getAllConfig,
  importConfigFromText,
  isSecretConfigKeyName,
  REQUIRES_RESTART_KEYS,
  setConfig,
} from "../../admin/config";
import { validateEditableConfigValue, } from "../../admin/config-keys";
import {
  CLASSIFIER_TAG_VOCABULARY_KEY,
  validateTagVocabulary,
  writeTagVocabulary,
} from "../../aux-pipeline/class-tag-vocab";
import { HOT_APPLY_PATHS, } from "../../config/hot-apply";
import { jsonSchema, } from "../../config/schema-class";
import { getLogger, } from "../../logger";
import { asError, safeJsonParse, } from "../../utils";
import {
  AdminSystemConfigBody,
  AdminSystemConfigImportBody,
  ErrorResponse,
  SuccessResponse,
} from "../../validation/schemas";
import {
  ErrorCode,
  HttpStatus,
  jsonError,
  jsonNoContent,
  jsonResponse,
  requirePermissionUserId,
  withPermissionAuth,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { AdminRouteOpts, } from "./types";
/**
 * @param opts
 * @param prefix
 * @returns Elysia plugin with system-config endpoints.
 */
export function systemConfigRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  return (
    new Elysia({ name: "admin-system-config", },)
      // -- Config JSON Schema (single source: section *Meta) --
      .get(`${prefix}/admin/config-schema`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        return jsonResponse({
          ...jsonSchema(),
          requires_restart_keys: Object.keys(REQUIRES_RESTART_KEYS,),
          hot_apply_paths: Object.keys(HOT_APPLY_PATHS,),
        },);
      }, {
        response: {
          200: t.Any(),
          403: ErrorResponse,
        },
      },)
      // -- Export persisted system_config rows (yaml/toml) --
      .get(`${prefix}/admin/system-config/export`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const format = ctx.query?.format === "toml" ? "toml" : "yaml";
        const rows = await getAllConfig(opts.database,);
        const body: Record<string, string> = {};
        for (const row of rows) {
          body[row.key] = isSecretConfigKeyName(row.key,) ? "***REDACTED***" : row.value;
        }

        try {
          await opts.database
            .insertInto("log_entries",)
            .values({
              id: crypto.randomUUID(),
              level: 6,
              timestamp: Date.now(),
              time: new Date().toISOString(),
              message: `System config exported as ${format} (${rows.length} keys)`,
              module: "admin-system-config",
              action: "system-config.export",
              event_type: "admin",
              entity_type: "system",
            },)
            .execute();
        } catch {
          // Audit trail is best-effort; export still succeeds.
        }

        const date = new Date().toISOString().slice(0, 10,);
        if (format === "toml") {
          const toml = Bun.TOML.stringify({ system_config: body, },) as string;
          return new Response(toml, {
            headers: {
              "Content-Type": "application/toml",
              "Content-Disposition": `attachment; filename="system-config-${date}.toml"`,
            },
          },);
        }

        const yaml = yamlDump({ system_config: body, }, { lineWidth: -1, noRefs: true, },);
        return new Response(yaml, {
          headers: {
            "Content-Type": "application/yaml",
            "Content-Disposition": `attachment; filename="system-config-${date}.yaml"`,
          },
        },);
      }, {
        response: {
          200: t.Any(),
          403: ErrorResponse,
        },
      },)
      // -- System configuration -------------------------------
      .get(`${prefix}/admin/system-config`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const configs = await getAllConfig(opts.database,);
        const decorated = configs.map((c,) => ({
          ...decorateConfigEntry(c,),
          value: isSecretConfigKeyName(c.key,) ? "***REDACTED***" : c.value,
        }));

        return jsonResponse(decorated,);
      }, {
        response: {
          200: t.Any(),
          403: ErrorResponse,
        },
      },)
      .patch(
        `${prefix}/admin/system-config`,
        async (ctx,) => {
          return withPermissionAuth(requestAuth(ctx,), "admin.system", async () => {
            const { key, value, description, } = ctx.body as { key: string; value: string; description?: string };

            const invalid = validateEditableConfigValue(key, value,);
            if (invalid !== null) {
              return jsonError(invalid, HttpStatus.BadRequest, ErrorCode.BadRequest,);
            }

            // The classifier tag vocabulary is a structured config value: it
            // must parse as a validated JSON string[] before it can persist.
            if (key === CLASSIFIER_TAG_VOCABULARY_KEY) {
              const parsed = safeJsonParse<unknown>(value,);
              const validated = validateTagVocabulary(parsed.ok ? parsed.value : null,);
              if (!validated.ok) {
                return jsonError(validated.error, HttpStatus.BadRequest, "VALIDATION_ERROR" as never,);
              }

              await writeTagVocabulary(opts.database, validated.tags,);
              return jsonResponse({ ok: true, requires_restart: false, },);
            }

            const requiresRestart = await setConfig(opts.database, key, value, description,);
            return jsonResponse({ ok: true, requires_restart: requiresRestart, },);
          },);
        },
        { body: AdminSystemConfigBody, response: { 200: SuccessResponse, 400: ErrorResponse, 403: ErrorResponse, }, },
      )
      // -- Import YAML/TOML config into system_config --
      .post(
        `${prefix}/admin/system-config/import`,
        async (ctx,) => {
          return withPermissionAuth(requestAuth(ctx,), "admin.system", async () => {
            const { format, content, } = ctx.body as { format: "yaml" | "toml"; content: string };
            try {
              const results = await importConfigFromText(opts.database, content, format,);
              // Audit trail: log only counts and secret-redacted keys, never values.
              try {
                await opts.database
                  .insertInto("log_entries",)
                  .values({
                    id: crypto.randomUUID(),
                    level: 6,
                    timestamp: Date.now(),
                    time: new Date().toISOString(),
                    message: `System config imported from ${format} (${results.length} keys)`,
                    module: "admin-system-config",
                    action: "system-config.import",
                    event_type: "admin",
                    entity_type: "system",
                  },)
                  .execute();
              } catch {
                // Audit trail is best-effort; import still succeeds.
              }

              return jsonResponse({
                imported: results.filter((r,) => r.action === "added").length,
                changed: results.filter((r,) => r.action === "changed").length,
                skipped: results.filter((r,) => r.action === "skipped").length,
                conflicts: results.filter((r,) => r.action === "conflict").length,
                results,
              },);
            } catch (error) {
              const err = asError(error,);
              getLogger().error({
                message: "System config import failed to parse",
                format,
                error: err.message,
              },);

              // Echo only a safe position hint, never the raw parser message.
              const pos = err.message.match(/line (\d+)(?: column (\d+))?/i,);
              const position = pos === null
                ? ""
                : ` near line ${pos[1]}${pos[2] === undefined ? "" : ` column ${pos[2]}`}`;

              return jsonError({
                message: `Failed to parse ${format} payload${position}`,
                status: HttpStatus.BadRequest,
                code: ErrorCode.ValidationError,
              },);
            }
          },);
        },
        { body: AdminSystemConfigImportBody, response: { 200: t.Any(), 400: ErrorResponse, 403: ErrorResponse, }, },
      )
      .delete(`${prefix}/admin/system-config/:key`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const key = ctx.params.key as string;
        const allConfig = await getAllConfig(opts.database,);
        if (!allConfig.find((c,) => c.key === key)) {
          return jsonError(`Unknown config key: ${key}`, HttpStatus.NotFound, ErrorCode.NotFound,);
        }

        await deleteConfig(opts.database, key,);

        try {
          await opts.database
            .insertInto("log_entries",)
            .values({
              id: crypto.randomUUID(),
              level: 6,
              timestamp: Date.now(),
              time: new Date().toISOString(),
              message: `System config key deleted: ${key}`,
              module: "admin-system-config",
              action: "system-config.delete",
              event_type: "admin",
              entity_type: "system",
            },)
            .execute();
        } catch {
          // Audit trail is best-effort; delete still succeeds.
        }

        return jsonNoContent();
      }, {
        response: {
          204: t.Void(),
          400: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },)
  );
}
