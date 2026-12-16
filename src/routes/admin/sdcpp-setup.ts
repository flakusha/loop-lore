// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * sd.cpp setup routes — operator-entered sd.cpp instances.
 *
 *   POST   /api/admin/sd-status/sdcpp/setup       — probe-gate + persist
 *   DELETE /api/admin/sd-status/sdcpp/setup/:name — remove a stored setup
 *
 * Mirrors the setup-providers route: operator input is validated before
 * anything is stored, the save is gated on a live reachability probe of the
 * target (502 with the structured reason when the instance cannot be probed —
 * nothing is stored), and responses never carry key material.
 * The route shape is shared with ComfyUI in `./sd-setup-routes`.
 */
import {
  DEFAULT_SDCPP_PROBE_TIMEOUT_MS,
  probeSdCpp,
} from "../../generation/image-engine/sdcpp-discovery";
import {
  deleteSdCppSetup,
  saveSdCppSetup,
} from "../../generation/image-engine/sdcpp-setup";
import {
  AdminSdCppSetupBody,
  AdminSdCppSetupResponse,
} from "../../validation/schemas";
import { sdSetupRoutes, } from "./sd-setup-routes";
import type { AdminRouteOpts, } from "./types";

/**
 * @param opts
 * @param prefix
 * @returns Elysia plugin with the sd.cpp setup endpoints.
 */
export function sdCppSetupRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  return sdSetupRoutes({
    cfg: {
      pluginName: "admin-sdcpp-setup",
      segment: "sdcpp",
      label: "sd.cpp",
      probeTimeoutMs: DEFAULT_SDCPP_PROBE_TIMEOUT_MS,
      probe: probeSdCpp,
      save: (db, input,) => saveSdCppSetup(db, input,),
      remove: deleteSdCppSetup,
      includeWorkflow: false,
      bodySchema: AdminSdCppSetupBody,
      createResponseSchema: AdminSdCppSetupResponse,
      createSummary: "Create or update an sd.cpp instance",
      createDescription: "Probes the target's native /sdcpp/v1/capabilities endpoint first — an instance " +
        "that cannot be probed is rejected with 502 and the structured reason, and nothing is stored. " +
        "The API key is stored sealed; omitting it on an update keeps the previously stored key, " +
        "passing an empty apiKey clears it. The saved instance joins the generation failover " +
        "candidates immediately; consumers that read only config-file providers (image-edit, " +
        "emotion avatars) do not consult stored setups yet.",
      deleteSummary: "Delete an sd.cpp instance",
    },
    opts,
    prefix,
  },);
}
