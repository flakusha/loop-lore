// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Config, } from "../../../config/schema";
import { extractAuth, forbiddenResponse, jsonResponse, } from "../../../routes/http-utils";
import { can, } from "../../../users/permissions";
import { ErrorResponse, SuccessResponse, } from "../../../validation/schemas";
import { discoverAllLoras, discoverLoras, } from "../discovery";
import { resolveBackendUrls, } from "./urls";

// ── Validation Schema ───────────────────────────────────

// Literal union so an omitted backend stays undefined and selects all backends.
// Optional(UnionEnum) silently injects "comfyui" instead.
const DiscoverBody = t.Object({
  backend: t.Optional(t.Union([t.Literal("comfyui",), t.Literal("sd-server",),],),),
  baseUrl: t.Optional(t.String(),),
  forceRefresh: t.Optional(t.Boolean(),),
},);

/**
 * POST /api/lora/discover — Trigger LoRA discovery for a backend.
 * @param config
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { lora: { discover: { ...; }; }; }; }, { ...; }, { ...; }>}
 */
export function discoverRoutes(config: Config, prefix = "/api",) {
  return new Elysia({ name: "lora-discover", },)
    .post(`${prefix}/lora/discover`, async (ctx,) => {
      const { userId, } = extractAuth(ctx,);
      if (!userId) {
        return jsonResponse({ error: "Unauthorized", code: "UNAUTHORIZED", }, 401,);
      }

      // Admin-only: discovery can trigger backend scans across all users.
      const { userRole, } = extractAuth(ctx,);
      if (!can(userRole, "admin.system",)) {
        return forbiddenResponse();
      }

      const input = ctx.body;

      // Resolve backend URLs from config — find by apiFamily, not by purpose
      const { comfyUrl, sdServerUrl, } = resolveBackendUrls(config,);

      if (input.backend) {
        // Discover from single backend
        const baseUrl = input.baseUrl ?? (input.backend === "comfyui" ? comfyUrl : sdServerUrl);
        const result = await discoverLoras(input.backend, baseUrl, {
          forceRefresh: input.forceRefresh,
        },);

        return jsonResponse({
          ok: !result.error,
          ...result,
        },);
      }

      // Probe only families with a configured provider. The localhost URLs in
      // resolveBackendUrls are fallbacks for the explicit-backend branch, not
      // backends worth scanning when nothing is configured.
      const sdProviders = config.generation?.providers?.sd ?? [];
      const allBackends: { backend: "comfyui" | "sd-server"; baseUrl: string }[] = [];
      if (sdProviders.some((p,) => p.apiFamily === "comfyui")) {
        allBackends.push({ backend: "comfyui", baseUrl: comfyUrl, },);
      }

      if (sdProviders.some((p,) => p.apiFamily === "sdcpp")) {
        allBackends.push({ backend: "sd-server", baseUrl: sdServerUrl, },);
      }

      const results = await discoverAllLoras(allBackends, {
        forceRefresh: input.forceRefresh,
      },);

      const allModels: import("../types").LoRAModel[] = [];
      const errors: string[] = [];
      for (const r of results) {
        for (const m of r.models) {
          allModels.push(m,);
        }

        if (r.error) {
          errors.push(r.error,);
        }
      }

      return jsonResponse({
        ok: errors.length === 0,
        models: allModels,
        results,
        errors: errors.length > 0 ? errors : undefined,
      },);
    }, {
      body: DiscoverBody,
      response: {
        200: SuccessResponse,
        401: ErrorResponse,
      },
      detail: {
        summary: "Discover LoRA models from a backend",
        description: "Triggers LoRA model discovery for a specific backend or all configured backends.",
        tags: ["LoRA",],
      },
    },);
}
