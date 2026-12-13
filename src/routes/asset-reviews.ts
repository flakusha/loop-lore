// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { decideAsset, flagAsset, getAssetReview, listFlaggedAssets, } from "../assets/service";
import type { DB, } from "../db/schema";
import { can, } from "../users/permissions";
import { HttpStatus, jsonError, jsonResponse, requireUserId, } from "./http-utils";

export function assetReviewRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "asset-reviews", },)
    .post(`${prefix}/assets/:id/review/flag`, async (ctx: any,) => {
      const userId = requireUserId(ctx,);
      if (userId instanceof Response) { return userId; }
      const body = ctx.body as { reason?: string };
      const rec = await flagAsset({ database, assetId: ctx.params.id, actorId: userId, reason: body?.reason, },);
      return jsonResponse(rec,);
    },)
    .post(`${prefix}/assets/:id/review/approve`, async (ctx: any,) => {
      const userId = requireUserId(ctx,);
      if (userId instanceof Response) { return userId; }
      if (!can(userId, "admin.character",)) { return jsonError("Forbidden", HttpStatus.Forbidden,); }
      const body = ctx.body as { reason?: string };
      const rec = await decideAsset({
        database,
        assetId: ctx.params.id,
        actorId: userId,
        state: "approved",
        reason: body?.reason,
      },);

      return jsonResponse(rec,);
    },)
    .post(`${prefix}/assets/:id/review/reject`, async (ctx: any,) => {
      const userId = requireUserId(ctx,);
      if (userId instanceof Response) { return userId; }
      if (!can(userId, "admin.character",)) { return jsonError("Forbidden", HttpStatus.Forbidden,); }
      const body = ctx.body as { reason?: string };
      const rec = await decideAsset({
        database,
        assetId: ctx.params.id,
        actorId: userId,
        state: "rejected",
        reason: body?.reason,
      },);

      return jsonResponse(rec,);
    },)
    .get(`${prefix}/assets/:id/review`, async (ctx: any,) => {
      const rec = await getAssetReview(database, ctx.params.id,);
      return jsonResponse(rec,);
    },)
    .get(`${prefix}/admin/asset-reviews`, async (ctx: any,) => {
      const userId = requireUserId(ctx,);
      if (userId instanceof Response) { return userId; }
      if (!can(userId, "admin.character",)) { return jsonError("Forbidden", HttpStatus.Forbidden,); }
      const q = ctx.query as { state?: string; limit?: string; offset?: string };
      const recs = await listFlaggedAssets({
        database,
        state: (q?.state as any) ?? "flagged",
        limit: q?.limit ? Number(q.limit,) : 50,
        offset: q?.offset ? Number(q.offset,) : 0,
      },);

      return jsonResponse(recs,);
    },);
}
