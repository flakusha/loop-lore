// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared probe-gated setup routes for the sd.cpp-family image engines
 * (ComfyUI, sd.cpp). Both providers expose the same operator flow —
 * probe the native endpoint, persist the stored setup only when the
 * probe answers, delete by name — differing only in the probe, the
 * schemas and the copy, so the route shape lives here once and each
 * provider file supplies its configuration.
 */
import type { TSchema, } from "@sinclair/typebox";
import { Elysia, t, } from "elysia";
import type { ImageProviderDefaults, } from "../../config/schema";
import { sdServerAuthHeaders, } from "../../generation/image-engine/sd-server-jobs";
import { SdSetupValidationError, } from "../../generation/image-engine/sd-setup-store";
import type { SaveSdSetupInput, } from "../../generation/image-engine/sd-setup-validation";
import { AdminSdSetupNameParams, ErrorResponse, } from "../../validation/schemas";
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
import { invalidPayloadOnError, validationRejection, } from "./setup-shared";
import type { AdminRouteOpts, } from "./types";

/** JSON body the setup endpoints accept (both providers share the shape). */
interface SdSetupBody {
  name: string;
  baseUrl: string;
  label?: string;
  purpose?: "generate" | "edit" | "both";
  workflow?: string;
  defaults?: Partial<ImageProviderDefaults>;
  apiKey?: string;
}

/** The probe outcome fields the routes branch on. */
interface SdProbeLike {
  reachable: boolean;
  reason?: string;
  detail?: string;
}

/** Per-provider configuration for {@link sdSetupRoutes}. */
export interface SdSetupRouteConfig {
  /** Elysia plugin name. */
  pluginName: string;
  /** URL segment under `/admin/sd-status/`. */
  segment: string;
  /** Display label used in error messages ("ComfyUI", "sd.cpp"). */
  label: string;
  /** Probe deadline forwarded to the provider probe. */
  probeTimeoutMs: number;
  /** Native reachability probe for the provider. */
  probe: (opts: { baseUrl: string; timeoutMs: number; headers?: Record<string, string> },) => Promise<SdProbeLike>;
  /** Persist a validated setup; returns the public provider descriptor. */
  save: (db: AdminRouteOpts["database"], input: SaveSdSetupInput,) => Promise<unknown>;
  /** Remove a stored setup by name. */
  remove: (db: AdminRouteOpts["database"], name: string,) => Promise<void>;
  /** Whether the payload carries the ComfyUI-only workflow field. */
  includeWorkflow: boolean;
  /** TypeBox body schema for the create endpoint. */
  bodySchema: TSchema;
  /** TypeBox response schema for the create endpoint. */
  createResponseSchema: TSchema;
  /** OpenAPI summary for the create endpoint. */
  createSummary: string;
  /** OpenAPI description for the create endpoint. */
  createDescription: string;
  /** OpenAPI summary for the delete endpoint. */
  deleteSummary: string;
}

/**
 * Build the probe-gated setup routes for one sd.cpp-family provider.
 * @param args - admin route options, route prefix and per-provider configuration
 * @returns Elysia plugin with the setup endpoints
 */
export function sdSetupRoutes(
  { cfg, opts, prefix, }: { cfg: SdSetupRouteConfig; opts: AdminRouteOpts; prefix: string },
) {
  return (
    new Elysia({ name: cfg.pluginName, },)
      // Schema violations are operator input errors, not protocol errors —
      // answer them with the same 400 the semantic validation returns.
      .onError(invalidPayloadOnError(`Invalid ${cfg.label} setup payload`,),)
      .post(`${prefix}/admin/sd-status/${cfg.segment}/setup`, async (ctx,) => {
        return withPermissionAuth(requestAuth(ctx,), "admin.system", async () => {
          const body = ctx.body as SdSetupBody;

          // Probe-gate: the target must answer its native endpoint BEFORE
          // anything is stored — validate host/params before save.
          const probe = await cfg.probe({
            baseUrl: body.baseUrl,
            timeoutMs: cfg.probeTimeoutMs,
            ...(body.apiKey ? { headers: sdServerAuthHeaders(body.apiKey,), } : {}),
          },);

          if (!probe.reachable) {
            return jsonError({
              message: `${cfg.label} instance not usable at ${body.baseUrl} — ${probe.reason}: ${probe.detail}`,
              status: HttpStatus.BadGateway,
              code: ErrorCode.BadGateway,
            },);
          }

          try {
            const provider = await cfg.save(opts.database, {
              name: body.name,
              baseUrl: body.baseUrl,
              ...(body.label !== undefined ? { label: body.label, } : {}),
              ...(body.purpose !== undefined ? { purpose: body.purpose, } : {}),
              ...(cfg.includeWorkflow && body.workflow !== undefined ? { workflow: body.workflow, } : {}),
              ...(body.defaults !== undefined ? { defaults: body.defaults, } : {}),
              ...(body.apiKey !== undefined ? { apiKey: body.apiKey, } : {}),
            },);

            return jsonResponse({ ok: true, provider, generationLive: true, },);
          } catch (error) {
            const rejection = validationRejection(error, SdSetupValidationError,);
            if (rejection) { return rejection; }
            throw error;
          }
        },);
      }, {
        detail: {
          summary: cfg.createSummary,
          description: cfg.createDescription,
          tags: ["Admin", "Providers",],
        },
        body: cfg.bodySchema,
        response: {
          200: cfg.createResponseSchema,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          502: ErrorResponse,
        },
      },)
      .delete(`${prefix}/admin/sd-status/${cfg.segment}/setup/:name`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const name = ctx.params.name as string;
        try {
          await cfg.remove(opts.database, name,);
        } catch (error) {
          const rejection = validationRejection(error, SdSetupValidationError,);
          if (rejection) { return rejection; }
          throw error;
        }

        return jsonNoContent();
      }, {
        params: AdminSdSetupNameParams,
        detail: {
          summary: cfg.deleteSummary,
          description: "Removes the stored setup descriptor and its sealed API key.",
          tags: ["Admin", "Providers",],
        },
        response: {
          204: t.Void(),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
        },
      },)
  );
}
