// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import {
  getHealthCache,
  getProviderHealth,
  getWatchdogHealth,
  providerToSummary,
  scanAllProviders,
} from "../../admin/provider-health";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { buildProviderFallbackMap, listProviders, } from "../../generation/providers/registry";
import type { ModelFit, } from "../../models/fit-lookup";
import type { GlobalScore, } from "../../models/global-score";
import { ErrorResponse, } from "../../validation/schemas";
import {
  ErrorCode,
  HttpStatus,
  jsonError,
  jsonResponse,
  requirePermissionUserId,
  requireUserId,
} from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";

import { instanceRestriction, instanceTosApplicability, } from "../../generation/routing/pool";
import {
  TOS_USE_CLASSES,
  type TosUseClass,
} from "../../generation/routing/task-signal";
import { nonprogrammingUseAcked, } from "../../integrations/harness/admin-settings";
import { isTosUseClass, } from "../../integrations/harness/admin-settings-validation";

/**
 * @param opts
 * @param opts.database
 * @param opts.config - when set, rescan diagnostics name the next configured provider as fallback
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { providers: { get: { ...; }; }; }; } & { ...; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function providersRoutes(opts: { database?: Kysely<DB>; config?: Config } = {}, prefix = "/api",) {
  return (
    new Elysia({ name: "admin-providers", },)
      // ── Provider list (admin-gated) ────────────────────────
      .get(`${prefix}/providers`, (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }
        const health = getHealthCache();
        const providers = Array.from(listProviders(), (p,) => {
          const status = health.find((h,) => h.name === p.name);
          return {
            name: p.name,
            label: p.capabilities.label,
            status: status?.status ?? "unknown",
          };
        },);

        return jsonResponse({ providers, },);
      }, {
        response: {
          200: t.Object({ providers: t.Array(t.Any(),), },),
          401: ErrorResponse,
          403: ErrorResponse,
        },
        detail: {
          summary: "List active providers",
          description: "Returns available providers for the settings dropdown. Requires the admin.system permission.",
          tags: ["Providers",],
        },
      },)
      // ── Provider restriction (any authenticated user) ──────
      // Chat-settings picker truth: resolves the same instanceRestriction
      // proof the candidate pool uses and returns only the classification.
      .get(`${prefix}/providers/:name/restriction`, (ctx: any,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }
        const name = ctx.params.name as string;
        const rawUse = ctx.query?.use as string | string[] | undefined;
        const requested = (Array.isArray(rawUse,) ? rawUse : rawUse === undefined ? [] : [rawUse,]).filter(
          (value,) => value !== "",
        );

        if (!requested.every((value,) => isTosUseClass(value,))) {
          return jsonError({
            message: "use must be a known ToS use class",
            status: HttpStatus.BadRequest,
            code: ErrorCode.BadRequest,
          },);
        }

        const applicability = instanceTosApplicability(name, opts.config,);
        const wanted = requested.length > 0 ? (requested as TosUseClass[]) : TOS_USE_CLASSES;
        const uses = wanted.map((use,) => {
          const row = applicability.uses[use];
          return {
            use,
            verdict: row.verdict,
            confidence: row.confidence,
            ackRequired: row.optIn === "admin-ack",
            acknowledged: nonprogrammingUseAcked(name, use,),
            noticeKey: row.noteKey ?? null,
            sourceUrl: row.sourceUrl ?? null,
            effectiveFrom: row.effectiveFrom ?? null,
          };
        },);

        return jsonResponse({
          name,
          entitlement: applicability.entitlement,
          matrixVersion: applicability.matrixVersion,
          restriction: instanceRestriction(name, opts.config,) ?? null,
          uses,
        },);
      }, {
        params: t.Object({ name: t.String({ minLength: 1, },), },),
        query: t.Object({ use: t.Optional(t.Union([t.String(), t.Array(t.String(),),],),), },),
        response: {
          200: t.Object({
            name: t.String(),
            entitlement: t.String(),
            matrixVersion: t.Number(),
            restriction: t.Union([
              t.Literal("unrestricted-api",),
              t.Literal("coding-plan-restricted",),
              t.Literal("local",),
              t.Null(),
            ],),
            uses: t.Array(t.Object({
              use: t.String(),
              verdict: t.Union([t.Literal("allowed",), t.Literal("denied",), t.Literal("unknown",),],),
              confidence: t.String(),
              ackRequired: t.Boolean(),
              acknowledged: t.Boolean(),
              noticeKey: t.Union([t.String(), t.Null(),],),
              sourceUrl: t.Union([t.String(), t.Null(),],),
              effectiveFrom: t.Union([t.String(), t.Null(),],),
            },),),
          },),
          400: ErrorResponse,
          401: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Resolve a provider name's ToS restriction and per-use verdicts",
          description:
            "Returns {name, entitlement, matrixVersion, restriction, uses} with one row per ToS use class (optionally narrowed by repeated ?use=). Requires an authenticated user; no baseUrl, command or credential material is exposed.",
          tags: ["Providers",],
        },
      },)
      // ── Provider management ────────────────────────────────
      .get(`${prefix}/admin/providers`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const health = getHealthCache();
        // Admin-only: never merged into the shared cache read by /api/health.
        const watchdog = opts.database ? await getWatchdogHealth(opts.database,) : null;
        const providers = Array.from(listProviders(), (p,) => {
          const status = health.find((h,) => h.name === p.name);
          return {
            name: p.name,
            label: p.capabilities.label,
            capabilities: p.capabilities,
            status: status?.status ?? "unknown",
            modelCount: status?.models.length ?? 0,
            latencyMs: status?.latencyMs,
            lastChecked: status?.lastChecked,
            error: status?.error,
          };
        },);

        return jsonResponse({ providers, watchdog, },);
      }, {
        response: {
          200: t.Object({
            providers: t.Array(t.Any(),),
            watchdog: t.Union([t.Any(), t.Null(),],),
          },),
          401: ErrorResponse,
          403: ErrorResponse,
        },
      },)
      .get(`${prefix}/admin/providers/:name/models`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const providerName = ctx.params.name as string;

        const health = getProviderHealth(providerName,);
        if (!health) {
          return jsonError({
            message: requestAuth(ctx,).t?.("admin.providerNotFound",) ?? "Provider not found",
            status: HttpStatus.NotFound,
            code: ErrorCode.NotFound,
          },);
        }

        // Cached llmfit verdicts per model id; nulls when the DB is
        // unavailable or no verdict matches — never a guess. Same for
        // the global board score: a separate badge, never merged into fit.
        let fit = new Map<string, ModelFit | null>();
        let globalScore = new Map<string, GlobalScore | null>();
        if (opts.database) {
          try {
            const { fitForModels, } = await import("../../models/fit-lookup");
            const { globalScoresForModels, } = await import("../../models/global-score");
            const ids = health.models.map((m,) => m.id);
            fit = await fitForModels(opts.database, ids,);
            globalScore = await globalScoresForModels(opts.database, ids,);
          } catch {
            fit = new Map<string, ModelFit | null>();
            globalScore = new Map<string, GlobalScore | null>();
          }
        }

        return jsonResponse({
          name: health.name,
          label: health.label,
          models: health.models.map((m,) => ({
            ...m,
            fit: fit.get(m.id,) ?? null,
            globalScore: globalScore.get(m.id,) ?? null,
          })),
          status: health.status,
        },);
      }, {
        response: {
          200: t.Object({ name: t.String(), label: t.String(), models: t.Array(t.Any(),), status: t.String(), },),
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
        },
      },)
      .post(`${prefix}/admin/providers/rescan`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const results = await scanAllProviders(opts.database, { fallbacks: buildProviderFallbackMap(opts.config,), },);
        return jsonResponse({
          providers: Array.from(results, (p,) => providerToSummary(p,),),
        },);
      }, {
        response: {
          200: t.Object({ providers: t.Array(t.Any(),), },),
          401: ErrorResponse,
          403: ErrorResponse,
        },
      },)
  );
}
