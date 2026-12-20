// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin llama-swap discovery/setup.
 *
 * GET /api/admin/llama-swap/status and PATCH /api/admin/llama-swap/config are
 * also mounted at /api/v1 by adminRoutes.
 *
 * Source of truth for the three writable fields is `LlamaSwapAutoStartConfig`
 * in packages/core/src/config/schema/auto-start.ts (`enabled`, `configPath`,
 * `listenPort`). DB overrides live in `system_config` under the mirrored dot
 * paths below and win over the file-plane `generation.autoStart.llamaSwap`.
 */
import { Elysia, t, } from "elysia";
import { setConfig, } from "../../admin/config";
import {
  LLAMA_SWAP_AUTOSTART_CONFIG_PATH_KEY,
  LLAMA_SWAP_AUTOSTART_ENABLED_KEY,
  LLAMA_SWAP_AUTOSTART_LISTEN_PORT_KEY,
  readConfiguredLlamaSwapModels,
  readEffectiveLlamaSwapConfig,
} from "../../llm/llama-swap-effective-config";
import { mergeModelStates, readRunningModels, resolveLlamaSwapBase, } from "../../llm/llama-swap-unload";
import {
  AdminLlamaSwapConfigBody,
  AdminLlamaSwapStatusResponse,
  ErrorResponse,
} from "../../validation/schemas";
import { withPermissionAuth, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { invalidPayloadOnError, } from "./setup-shared";
import type { AdminRouteOpts, } from "./types";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Admin llama-swap discovery/setup.
 *
 * GET /api/admin/llama-swap/status and PATCH /api/admin/llama-swap/config are
 * also mounted at /api/v1 by adminRoutes.
 *
 * Source of truth for the three writable fields is `LlamaSwapAutoStartConfig`
 * `listenPort`). DB overrides live in `system_config` under the mirrored dot
 * paths below and win over the file-plane `generation.autoStart.llamaSwap`.
 */
// Boundary validation lives in AdminLlamaSwapConfigBody.
// Boundary validation failures are mapped to 400 by the plugin's onError hook.

/**
 * Status response with per-model install state. The shared base schema keeps
 * the contract; the composite adds the fields the sibling-owned base does not
 * declare yet (an Elysia response schema strips undeclared keys).
 */
const AdminLlamaSwapStatusWithModelState = t.Composite([
  AdminLlamaSwapStatusResponse,
  t.Object({
    models: t.Optional(t.Array(t.Object({
      id: t.String(),
      fitLevel: t.Union([t.String(), t.Null(),],),
      bestQuant: t.Union([t.String(), t.Null(),],),
      configured: t.Boolean(),
      running: t.Boolean(),
    },),),),
  },),
],);

// Boundary validation lives in AdminLlamaSwapConfigBody.

// Boundary validation failures are mapped to 400 by the plugin's onError hook.

/**
 * Resolve the honest status view from DB overrides + file config.
 * @param opts Shared admin route options.
 * @returns The exact shape served by GET and returned after PATCH.
 */
async function readStatus(opts: AdminRouteOpts,) {
  const effective = await readEffectiveLlamaSwapConfig(
    opts.database,
    opts.config.generation?.autoStart?.llamaSwap,
  );

  const base = resolveLlamaSwapBase({ listenPort: effective?.listenPort, },);
  const probe = base.trim() === ""
    ? { ok: false, ids: [], }
    : await readRunningModels({ llamaSwapBase: base, timeoutMs: 1_500, },);

  // Installed catalog = configured YAML models merged with the warm set.
  // A missing/unreadable config file degrades to the running-only view.
  const configured = effective?.configPath ? await readConfiguredLlamaSwapModels(effective.configPath,) : [];
  const merged = mergeModelStates(configured, probe.ids,);

  // Presentation only: cached llmfit verdicts for every listed id. Fit
  // fields stay null on a miss; never a guess.
  let models = merged.map((entry,) => ({
    ...entry,
    fitLevel: null as string | null,
    bestQuant: null as string | null,
  }));

  if (merged.length > 0) {
    try {
      const { fitForModels, } = await import("../../models/fit-lookup");
      const fits = await fitForModels(opts.database, merged.map((entry,) => entry.id),);
      models = merged.map((entry,) => {
        const fit = fits.get(entry.id,);
        return { ...entry, fitLevel: fit?.fitLevel ?? null, bestQuant: fit?.bestQuant ?? null, };
      },);
    } catch {
      // Keep the null-fit models;
    }
  }

  return {
    configured: effective?.configPath !== undefined && effective.configPath !== "",
    autoStartEnabled: effective?.enabled ?? false,
    listenPort: effective?.listenPort ?? null,
    configPath: effective?.configPath || null,
    // `ok` is a real reachability signal from GET /running: an idle proxy still
    // answers ok:true with no ids; an unreachable/malformed proxy answers ok:false.
    running: probe.ok,
    models,
  };
}

/**
 * Admin llama-swap discovery/setup routes.
 * @param opts Shared admin route options (database + config).
 * @param prefix Route prefix; the v1 surface passes "/api/v1".
 * @returns The Elysia plugin exposing status GET and config PATCH.
 */
export function llamaSwapRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  return (
    new Elysia({ name: "admin-llama-swap", },)
      .onError(invalidPayloadOnError("Invalid llama-swap config payload",),)
      .get(`${prefix}/admin/llama-swap/status`, async (ctx,) => {
        return withPermissionAuth(
          requestAuth(ctx,),
          "admin.system",
          async () => Response.json(await readStatus(opts,),),
        );
      }, {
        response: { 200: AdminLlamaSwapStatusWithModelState, 403: ErrorResponse, },
      },)
      .patch(`${prefix}/admin/llama-swap/config`, async (ctx,) => {
        const body = ctx.body;
        return withPermissionAuth(requestAuth(ctx,), "admin.system", async () => {
          if (body.autoStartEnabled !== undefined) {
            await setConfig(
              opts.database,
              LLAMA_SWAP_AUTOSTART_ENABLED_KEY,
              String(body.autoStartEnabled,),
              "Auto-start llama-swap proxy (admin override)",
            );
          }

          if (body.listenPort !== undefined) {
            await setConfig(
              opts.database,
              LLAMA_SWAP_AUTOSTART_LISTEN_PORT_KEY,
              String(body.listenPort,),
              "llama-swap proxy listen port (admin override)",
            );
          }

          if (body.configPath !== undefined) {
            await setConfig(
              opts.database,
              LLAMA_SWAP_AUTOSTART_CONFIG_PATH_KEY,
              body.configPath.trim(),
              "llama-swap config YAML path (admin override)",
            );
          }

          return Response.json(await readStatus(opts,),);
        },);
      }, {
        body: AdminLlamaSwapConfigBody,
        response: {
          200: AdminLlamaSwapStatusWithModelState,
          400: ErrorResponse,
          403: ErrorResponse,
        },
      },)
  );
}
