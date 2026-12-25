// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import { METRICS, } from "../../models/ranking-metric";
import {
  loadRankingOverrides,
  parseRankingOverrides,
  saveRankingOverrides,
} from "../../models/ranking-overrides";
import { authorityOf, RANKING_SOURCES, } from "../../models/ranking-sources";
import { ErrorResponse, } from "../../validation/schemas";
import { HttpStatus, jsonError, jsonResponse, requirePermissionUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { AdminRouteOpts, } from "./types";

/** Source registry in the shape the admin panel renders. */
function sourceList() {
  return Object.entries(RANKING_SOURCES,).map(([name, source,],) => ({
    name,
    authority: authorityOf(name,),
    description: source.description,
  }));
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia}
 */
export function modelRankingsRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  return (
    new Elysia({ name: "admin-model-rankings", },)
      // ── Ranking sources, metrics, and overrides ────────────
      .get(`${prefix}/admin/model-rankings/overrides`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const overrides = await loadRankingOverrides(opts.database,);

        return jsonResponse({
          overrides,
          sources: sourceList(),
          capabilities: [...new Set(Object.values(METRICS,).map((metric,) => metric.capability),),],
          metrics: Object.values(METRICS,).map((metric,) => metric.canonical),
        },);
      }, {
        response: {
          200: t.Object({
            overrides: t.Any(),
            sources: t.Array(t.Any(),),
            capabilities: t.Array(t.String(),),
            metrics: t.Array(t.String(),),
          },),
          401: ErrorResponse,
          403: ErrorResponse,
        },
      },)
      .put(`${prefix}/admin/model-rankings/overrides`, async (ctx,) => {
        const userId = requirePermissionUserId(requestAuth(ctx,), "admin.system",);
        if (typeof userId !== "string") { return userId; }

        const parsed = parseRankingOverrides(ctx.body,);
        if (!parsed.ok) {
          return jsonError(parsed.errors.join("; ",), HttpStatus.BadRequest,);
        }

        await saveRankingOverrides(opts.database, parsed.value,);
        return jsonResponse({ overrides: parsed.value, sources: sourceList(), },);
      }, {
        body: t.Any(),
        response: {
          200: t.Object({ overrides: t.Any(), sources: t.Array(t.Any(),), },),
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
        },
      },)
  );
}
