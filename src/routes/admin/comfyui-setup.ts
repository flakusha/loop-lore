// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ComfyUI setup routes — operator-entered ComfyUI instances.
 *
 *   POST   /api/admin/sd-status/comfyui/setup       — probe-gate + persist
 *   DELETE /api/admin/sd-status/comfyui/setup/:name — remove a stored setup
 *
 * Mirrors the sd.cpp setup route: operator input is validated before anything
 * is stored, the save is gated on a live `/system_stats` reachability probe of
 * the target (502 with the structured reason when the instance cannot be
 * probed — nothing is stored), and responses never carry key material.
 * The route shape is shared with sd.cpp in `./sd-setup-routes`.
 */
import {
  DEFAULT_COMFYUI_PROBE_TIMEOUT_MS,
  probeComfyUI,
} from "../../generation/image-engine/comfyui-discovery";
import {
  deleteComfyUISetup,
  saveComfyUISetup,
} from "../../generation/image-engine/comfyui-setup";
import {
  AdminComfyUISetupBody,
  AdminComfyUISetupResponse,
} from "../../validation/schemas";
import { sdSetupRoutes, } from "./sd-setup-routes";
import type { AdminRouteOpts, } from "./types";

/**
 * @param opts - admin route options (config snapshot + database)
 * @param prefix - route prefix
 * @returns Elysia plugin with the ComfyUI setup endpoints
 */
export function comfyUISetupRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  return sdSetupRoutes({
    cfg: {
      pluginName: "admin-comfyui-setup",
      segment: "comfyui",
      label: "ComfyUI",
      probeTimeoutMs: DEFAULT_COMFYUI_PROBE_TIMEOUT_MS,
      probe: probeComfyUI,
      save: saveComfyUISetup,
      remove: deleteComfyUISetup,
      includeWorkflow: true,
      bodySchema: AdminComfyUISetupBody,
      createResponseSchema: AdminComfyUISetupResponse,
      createSummary: "Create or update a ComfyUI instance",
      createDescription: "Probes the target's native /system_stats endpoint first — an instance that cannot " +
        "be probed is rejected with 502 and the structured reason, and nothing is stored. The API key " +
        "(Bearer credential for reverse-proxy-fronted engines) is stored sealed; omitting it on an " +
        "update keeps the previously stored key, passing an empty apiKey clears it. The saved instance " +
        "joins the generation failover candidates immediately; the assistant /image ComfyUI-first " +
        "routing (imageRouting.comfyUiFirst) orders it ahead of the chain when enabled.",
      deleteSummary: "Delete a ComfyUI instance",
    },
    opts,
    prefix,
  },);
}
