// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { resolveAsset, } from "../assets/serve-handlers";
import {
  decideAsset,
  flagAsset,
  getAssetReview,
  listFlaggedAssets,
  type ReviewState,
} from "../assets/service";
import type { DB, } from "../db/schema";
import { ErrorResponse, } from "../validation/schemas";
import {
  HttpStatus,
  jsonError,
  jsonResponse,
  requirePermissionUserId,
  requireUserId,
} from "./http-utils";
import { requestAuth, } from "./http-utils/handler-context";

/** The service review-state union, as a runtime set for `?state=` validation. */
const REVIEW_STATES: readonly ReviewState[] = ["none", "flagged", "approved", "rejected",];

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/**
 * Whether a raw query value is one of the persisted review states.
 * @param value - raw `?state=` value
 * @returns true when the value is a {@link ReviewState}
 */
function isReviewState(value: string,): value is ReviewState {
  return REVIEW_STATES.some((state,) => state === value);
}

/**
 * Integer query parameter: anything non-integer or below `min` falls back to
 * `fallback`, values above `max` clamp to `max`.
 * @param raw - raw query value
 * @param fallback - value used when `raw` is absent or malformed
 * @param min - lowest accepted value
 * @param max - highest returned value
 * @returns the sanitized integer
 */
function parseBoundedInt(raw: string | undefined, fallback: number, min: number, max: number,): number {
  if (raw === undefined || raw === "") { return fallback; }
  const parsed = Number(raw,);
  if (!Number.isInteger(parsed,) || parsed < min) { return fallback; }
  return Math.min(parsed, max,);
}

export function assetReviewRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "asset-reviews", },)
    .post(`${prefix}/assets/:id/review/flag`, async (ctx,) => {
      const userId = requireUserId(ctx,);
      if (userId instanceof Response) { return userId; }
      const { userRole, } = requestAuth(ctx,);
      const resolved = await resolveAsset(database, ctx.params.id, userId, userRole,);
      if (resolved instanceof Response) { return resolved; }
      const body = ctx.body as { reason?: string };
      const rec = await flagAsset({ database, assetId: ctx.params.id, actorId: userId, reason: body?.reason, },);
      return jsonResponse(rec,);
    }, { response: { 401: ErrorResponse, 404: ErrorResponse, }, },)
    .post(`${prefix}/assets/:id/review/approve`, async (ctx,) => {
      const userId = requirePermissionUserId(requestAuth(ctx,), "admin.character",);
      if (typeof userId !== "string") { return userId; }
      const body = ctx.body as { reason?: string };
      const rec = await decideAsset({
        database,
        assetId: ctx.params.id,
        actorId: userId,
        state: "approved",
        reason: body?.reason,
      },);

      return jsonResponse(rec,);
    }, { response: { 401: ErrorResponse, 403: ErrorResponse, }, },)
    .post(`${prefix}/assets/:id/review/reject`, async (ctx,) => {
      const userId = requirePermissionUserId(requestAuth(ctx,), "admin.character",);
      if (typeof userId !== "string") { return userId; }
      const body = ctx.body as { reason?: string };
      const rec = await decideAsset({
        database,
        assetId: ctx.params.id,
        actorId: userId,
        state: "rejected",
        reason: body?.reason,
      },);

      return jsonResponse(rec,);
    }, { response: { 401: ErrorResponse, 403: ErrorResponse, }, },)
    .get(`${prefix}/assets/:id/review`, async (ctx,) => {
      // The record carries reviewer ids and free-text reasons, so the read is
      // gated exactly like approve/reject — no anonymous or non-admin reader.
      const userId = requirePermissionUserId(requestAuth(ctx,), "admin.character",);
      if (typeof userId !== "string") { return userId; }
      const rec = await getAssetReview(database, ctx.params.id,);
      return jsonResponse(rec,);
    }, { response: { 401: ErrorResponse, 403: ErrorResponse, }, },)
    .get(`${prefix}/admin/asset-reviews`, async (ctx,) => {
      const userId = requirePermissionUserId(requestAuth(ctx,), "admin.character",);
      if (typeof userId !== "string") { return userId; }
      const q = ctx.query as { state?: string; limit?: string; offset?: string };
      let state: ReviewState = "flagged";
      if (q?.state) {
        if (!isReviewState(q.state,)) { return jsonError("Invalid state", HttpStatus.BadRequest,); }
        state = q.state;
      }

      const recs = await listFlaggedAssets({
        database,
        state,
        limit: parseBoundedInt(q?.limit, DEFAULT_LIMIT, 1, MAX_LIMIT,),
        offset: parseBoundedInt(q?.offset, 0, 0, Number.MAX_SAFE_INTEGER,),
      },);

      return jsonResponse(recs,);
    }, { response: { 400: ErrorResponse, 401: ErrorResponse, 403: ErrorResponse, }, },);
}
