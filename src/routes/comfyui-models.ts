// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ComfyUI model candidates for the settings/preferences surfaces.
 * GET /api/v1/comfyui/models — discover names and resolve the active selection.
 */
import { isComfyUIModelName, } from "@loop-lore/core/config/schema/providers";
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { getConfigValue, } from "../admin/config";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { ComfyUIClient, } from "../generation/providers/comfyui";
import {
  COMFYUI_MODEL_ROLES,
  type ComfyUIModelOverrides,
  discoverComfyUIModels,
  resolveComfyUIModels,
} from "../generation/providers/comfyui-model-discovery";
import { jsonParseOr, } from "../utils";
import {
  ComfyUIModelQuery,
  ErrorResponse,
} from "../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, requireUserId, } from "./http-utils";

/** Admin system_config key pattern for a provider-wide model pin. */
export const comfyUIModelConfigKey = (provider: string,): string => `comfyui.models.${provider}`;

/** @param raw - persisted override blob (unknown by design) */
function parseOverrides(raw: unknown,): ComfyUIModelOverrides | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw,)) { return undefined; }
  const entry = raw as Record<string, unknown>;
  const out: ComfyUIModelOverrides = {};
  for (const role of COMFYUI_MODEL_ROLES) {
    const name = entry[role];
    if (typeof name === "string" && isComfyUIModelName(role, name,)) { out[role] = name; }
  }

  if (typeof entry.noVae === "boolean") { out.noVae = entry.noVae; }
  return Object.keys(out,).length > 0 ? out : undefined;
}

/** @param raw - JSON string stored in system_config */
function parseAdminOverride(raw: string | undefined,): ComfyUIModelOverrides | undefined {
  if (!raw) { return undefined; }
  return parseOverrides(jsonParseOr<unknown>(raw, null,),);
}

/**
 * Resolve persisted user/admin pins for generation paths. User picks win
 * over the admin entry; config-file pins stay the engine's own fallback.
 * @param database - DB handle
 * @param userId - owner whose settings carry per-provider picks
 * @param providerNames - distinct provider instance names in one request
 * @returns validated overrides keyed by provider name
 */
export async function resolveStoredComfyUIModelPins(
  database: Kysely<DB>,
  userId: string,
  providerNames: readonly string[],
): Promise<Record<string, ComfyUIModelOverrides>> {
  const userRow = await database
    .selectFrom("users",)
    .select("settings",)
    .where("id", "=", userId,)
    .executeTakeFirst();

  const settings = jsonParseOr<{ comfyUiModels?: Record<string, unknown> }>(
    userRow?.settings ?? "{}",
    {},
  );

  const pins: Record<string, ComfyUIModelOverrides> = {};
  for (const name of providerNames) {
    const user = parseOverrides(settings.comfyUiModels?.[name],);
    const admin = parseAdminOverride(
      await getConfigValue(database, comfyUIModelConfigKey(name,),),
    );

    const merged: ComfyUIModelOverrides = { ...admin, ...user, };
    if (Object.keys(merged,).length > 0) { pins[name] = merged; }
  }

  return pins;
}

const ComfyUIModelRoleViewSchema = t.Object({
  candidates: t.Array(t.String(),),
  selected: t.Union([t.String(), t.Null(),],),
  source: t.UnionEnum(["user", "admin", "config", "discovery", "none",],),
},);

/**
 * @param opts - config snapshot + database handle
 * @param prefix - route prefix
 * @returns Elysia plugin with the ComfyUI model-discovery endpoint
 */
export function comfyUIModelRoutes(
  opts: { config: Config; database: Kysely<DB> },
  prefix = "/api/v1",
) {
  return new Elysia({ name: "comfyui-models", },).get(
    `${prefix}/comfyui/models`,
    async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (typeof userId !== "string") { return userId; }

      const kind = ctx.query.kind ?? "video";
      const allProviders = kind === "image"
        ? opts.config.generation.providers.sd ?? []
        : opts.config.generation.providers.video ?? [];

      const wanted = ctx.query.provider;
      const provider = wanted ? allProviders.find((entry,) => entry.name === wanted) : allProviders[0];
      if (!provider) {
        if (wanted !== undefined) {
          return jsonError(`Unknown ComfyUI ${kind} provider: ${wanted}`, HttpStatus.NotFound,);
        }

        // No provider configured is normal state, not an error: return the
        // empty view so bare settings opens stay 200 (no 404 page noise).
        return jsonResponse({
          provider: null,
          ...resolveComfyUIModels({
            discovered: { clip: [], diffusion: [], vae: [], checkpoint: [], clip_vision: [], loras: [], },
          },),
        },);
      }

      const client = new ComfyUIClient({
        baseUrl: provider.baseUrl,
        timeout: provider.timeout,
        ...(provider.apiKey ? { apiKey: provider.apiKey, } : {}),
      },);

      const discovered = await discoverComfyUIModels(client,);

      const userRow = await opts.database
        .selectFrom("users",)
        .select("settings",)
        .where("id", "=", userId,)
        .executeTakeFirst();

      const settings = jsonParseOr<{ comfyUiModels?: Record<string, unknown> }>(
        userRow?.settings ?? "{}",
        {},
      );

      const adminRaw = await getConfigValue(opts.database, comfyUIModelConfigKey(provider.name,),);

      const view = resolveComfyUIModels({
        discovered,
        config: (provider as { models?: ComfyUIModelOverrides }).models,
        admin: parseAdminOverride(adminRaw,),
        user: parseOverrides(settings.comfyUiModels?.[provider.name],),
      },);

      return jsonResponse({ provider: provider.name, ...view, },);
    },
    {
      query: ComfyUIModelQuery,
      response: {
        200: t.Object({
          provider: t.Union([t.String(), t.Null(),],),
          noVae: t.Boolean(),
          clip: t.Array(t.String(),),
          diffusion: t.Array(t.String(),),
          vae: t.Array(t.String(),),
          checkpoint: t.Array(t.String(),),
          clip_vision: t.Array(t.String(),),
          loras: t.Array(t.String(),),
          clipRole: ComfyUIModelRoleViewSchema,
          diffusionRole: ComfyUIModelRoleViewSchema,
          vaeRole: ComfyUIModelRoleViewSchema,
          checkpointRole: ComfyUIModelRoleViewSchema,
          clipVisionRole: ComfyUIModelRoleViewSchema,
          lorasRole: ComfyUIModelRoleViewSchema,
        },),
        401: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
      },
    },
  );
}
