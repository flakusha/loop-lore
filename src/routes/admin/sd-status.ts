// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * sd.cpp status routes: a plain liveness probe of the local auto-started
 * instance plus the discovery sweep over every candidate instance.
 *
 *   GET /api/admin/sd-status         — liveness of the local sd.cpp port
 *   GET /api/admin/sd-status/sdcpp   — probe every candidate instance
 *
 * The sweep shape is shared with ComfyUI in `./sd-status-routes`.
 */
import { t, } from "elysia";
import {
  AUTO_START_SDCPP_NAME,
  autoStartSdCppBaseUrl,
  DEFAULT_SDCPP_PORT,
} from "../../generation/image-engine/auto-start-providers";
import {
  DEFAULT_SDCPP_PROBE_TIMEOUT_MS,
  probeSdCpp,
  type SdCppProbeReachable,
} from "../../generation/image-engine/sdcpp-discovery";
import { listSdCppSetups, sdCppSecretKey, } from "../../generation/image-engine/sdcpp-setup";
import { safeFetch, } from "../../utils";
import { AdminSdCppDiscoveryResponse, ErrorResponse, } from "../../validation/schemas";
import { jsonResponse, requirePermissionUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { sdStatusDiscoveryRoutes, } from "./sd-status-routes";
import type { AdminRouteOpts, } from "./types";

/**
 * @param opts - admin route options (config snapshot + database)
 * @param prefix - route prefix
 * @returns Elysia plugin with the sd.cpp status and discovery sweep endpoints
 */
export function sdStatusRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  return (
    sdStatusDiscoveryRoutes({
      cfg: {
        pluginName: "admin-sd-status",
        segment: "sdcpp",
        apiFamily: "sdcpp",
        probeTimeoutMs: DEFAULT_SDCPP_PROBE_TIMEOUT_MS,
        probe: probeSdCpp,
        listSetups: listSdCppSetups,
        secretKey: sdCppSecretKey,
        dedupeAutoStartByUrl: true,
        autoStart: (routeOpts,) => {
          const autoStart = routeOpts.config.generation?.autoStart?.sdCpp;
          return autoStart?.enabled
            ? {
              name: "auto-start",
              baseUrl: autoStartSdCppBaseUrl(routeOpts.config,),
              providerName: AUTO_START_SDCPP_NAME,
            }
            : undefined;
        },
        extraFields: () => ({}),
        reachableFields: (probe,) => {
          const reachable = probe as SdCppProbeReachable;
          return {
            models: [...reachable.models,],
            ...(reachable.version ? { version: reachable.version, } : {}),
            ...(reachable.state ? { state: reachable.state, } : {}),
            ...(reachable.serverError ? { serverError: reachable.serverError, } : {}),
          };
        },
        attachEntries: async (providers, routeOpts,) => {
          // Presentation only: attach cached llmfit verdicts to probed
          // model ids. A miss (or any failure) leaves the entry untouched.
          try {
            const ids = [
              ...new Set(
                providers.flatMap((p,) => Array.isArray(p["models"],) ? p["models"] as string[] : []),
              ),
            ];

            if (ids.length === 0) { return; }
            const { fitForModels, } = await import("../../models/fit-lookup");
            const fits = await fitForModels(routeOpts.database, ids,);
            for (const p of providers) {
              const models = Array.isArray(p["models"],) ? p["models"] as string[] : [];
              const modelFits = models.flatMap((id,) => {
                const fit = fits.get(id,);
                return fit ? [{ id, fitLevel: fit.fitLevel, bestQuant: fit.bestQuant, },] : [];
              },);

              if (modelFits.length > 0) { p["modelFits"] = modelFits; }
            }
          } catch {
            // No fit data is a valid answer; never fail the sweep for it.
          }
        },
        responseSchema: AdminSdCppDiscoveryResponse,
        summary: "Probe every sd.cpp instance",
        description: "Probes the native /sdcpp/v1/capabilities endpoint of each candidate sd.cpp " +
          "instance — stored setups, config-file providers and the auto-spawned instance — and reports " +
          "reachability, version, loaded-model state, models and the structured skip reason. " +
          "Never carries key material.",
      },
      opts,
      prefix,
    },)
      // ── SD.CPP status ──────────────────────────────────────
      .get(`${prefix}/admin/sd-status`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const config = opts.config;
        const sdPort: number = (config as any).generation?.autoStart?.sdCpp?.port ?? DEFAULT_SDCPP_PORT;
        let status: "running" | "stopped" | "unknown";
        let latencyMs: number | null = null;

        const start = Date.now();
        const result = await safeFetch<string>(`http://127.0.0.1:${String(sdPort,)}/`, {
          timeout: 5_000,
          parseJson: false,
        },);

        if (result.ok || result.status !== undefined) {
          latencyMs = Date.now() - start;
        }

        status = result.ok ? "running" : "stopped";

        return jsonResponse({
          status,
          port: sdPort,
          latencyMs,
        },);
      }, {
        response: {
          200: t.Object({ status: t.String(), port: t.Number(), latencyMs: t.Optional(t.Number(),), },),
          401: ErrorResponse,
          403: ErrorResponse,
        },
      },)
  );
}
