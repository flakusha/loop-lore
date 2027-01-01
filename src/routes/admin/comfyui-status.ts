// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ComfyUI discovery sweep — the sd.cpp counterpart in `sd-status.ts`, against
 * ComfyUI's native `/system_stats` readiness endpoint.
 *
 *   GET /api/admin/sd-status/comfyui — probe every candidate instance
 *
 * Candidates: stored setups first (they override same-name config providers on
 * the dispatch path), then config-file ComfyUI providers, then the enabled
 * auto-start standalone instance. Never echoes key material. The sweep shape
 * is shared with sd.cpp in `./sd-status-routes`.
 */
import {
  AUTO_START_COMFYUI_NAME,
  autoStartComfyUIBaseUrl,
} from "../../generation/image-engine/auto-start-providers";
import {
  type ComfyUIProbeReachable,
  DEFAULT_COMFYUI_PROBE_TIMEOUT_MS,
  probeComfyUI,
} from "../../generation/image-engine/comfyui-discovery";
import {
  comfyUISecretKey,
  listComfyUISetups,
} from "../../generation/image-engine/comfyui-setup";
import { getComfyUIAutoStartStatus, } from "../../services/server-external-manager/start-comfy";
import { AdminComfyUIDiscoveryResponse, } from "../../validation/schemas";
import { sdStatusDiscoveryRoutes, } from "./sd-status-routes";
import type { AdminRouteOpts, } from "./types";

/**
 * @param opts - admin route options (config snapshot + database)
 * @param prefix - route prefix
 * @returns Elysia plugin with the ComfyUI discovery sweep endpoint
 */
export function comfyUIStatusRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  return sdStatusDiscoveryRoutes({
    cfg: {
      pluginName: "admin-comfyui-status",
      segment: "comfyui",
      apiFamily: "comfyui",
      probeTimeoutMs: DEFAULT_COMFYUI_PROBE_TIMEOUT_MS,
      probe: probeComfyUI,
      listSetups: listComfyUISetups,
      secretKey: comfyUISecretKey,
      dedupeAutoStartByUrl: false,
      autoStart: (routeOpts,) => {
        const cfg = routeOpts.config.generation?.autoStart?.comfyui;
        return cfg?.enabled
          ? {
            name: "auto-start",
            baseUrl: autoStartComfyUIBaseUrl(routeOpts.config,),
            providerName: AUTO_START_COMFYUI_NAME,
          }
          : undefined;
      },
      // The auto-started instance carries its lifecycle state alongside the
      // probe outcome: starting/failed/stopped read here even while unreachable.
      extraFields: (candidate,) => {
        const autoStart = candidate.source === "auto-start" ? getComfyUIAutoStartStatus() : undefined;
        return autoStart === undefined
          ? {}
          : {
            autoStartState: autoStart.state,
            ...(autoStart.reason !== undefined ? { autoStartReason: autoStart.reason, } : {}),
          };
      },
      reachableFields: (probe,) => {
        const reachable = probe as ComfyUIProbeReachable;
        return {
          devices: reachable.devices.map((device,) => ({ ...device, })),
          ...(reachable.version ? { version: reachable.version, } : {}),
          ...(reachable.pythonVersion ? { pythonVersion: reachable.pythonVersion, } : {}),
          ...(reachable.pytorchVersion ? { pytorchVersion: reachable.pytorchVersion, } : {}),
        };
      },
      responseSchema: AdminComfyUIDiscoveryResponse,
      summary: "Probe every ComfyUI instance",
      description: "Probes the native /system_stats endpoint of each candidate ComfyUI instance — " +
        "stored setups and config-file providers — and reports reachability, the ComfyUI version, " +
        "advertised compute devices and the structured skip reason. Never carries key material.",
    },
    opts,
    prefix,
  },);
}
