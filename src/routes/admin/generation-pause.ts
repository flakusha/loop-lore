// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin global generation pause control.
 *
 * Pauses NEW generation starts across the server (LLM, image/video/audio,
 * harness queue dispatch, auto-gen). In-flight work continues; cancel still
 * works. State lives in system_config.generation_paused.
 */
import { Elysia, t, } from "elysia";
import { logEntryEnvelope, } from "../../db/log-entries";
import { getGenerationHoldState, setGenerationHeld, } from "../../generation/global-hold";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, withPermissionAuth, } from "../http-utils";
import type { PermissionGuardCtx, } from "../http-utils/auth-narrowing";
import type { AdminRouteOpts, } from "./types";

const PauseStateResponse = t.Object({
  paused: t.Boolean(),
  key: t.String(),
  updatedAt: t.Nullable(t.String(),),
},);

function parsePauseBody(body: unknown,): { paused: boolean; reason?: string } | { error: string } {
  if (!body || typeof body !== "object" || !("paused" in body)) {
    return { error: "paused must be a boolean", };
  }

  const paused = body.paused;
  if (typeof paused !== "boolean") { return { error: "paused must be a boolean", }; }
  const reason = "reason" in body && typeof body.reason === "string" ? body.reason.trim() : "";
  return { paused, reason: reason.length > 0 ? reason : undefined, };
}

/**
 * Admin routes for the global generation pause kill-switch.
 * @param opts
 * @param prefix
 */
export function generationPauseRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  return new Elysia({ name: "admin-generation-pause", },)
    .get(`${prefix}/admin/generation/pause`, async (ctx,) => {
      // Elysia context is structurally compatible but not nominally typed as PermissionGuardCtx.
      return withPermissionAuth(ctx as unknown as PermissionGuardCtx, "admin.system", async () => {
        const state = await getGenerationHoldState(opts.database,);
        return jsonResponse({ paused: state.paused, key: state.key, updatedAt: state.updatedAt, },);
      },);
    }, {
      response: { 200: PauseStateResponse, 401: ErrorResponse, 403: ErrorResponse, },
    },)
    .put(`${prefix}/admin/generation/pause`, async (ctx,) => {
      // Elysia context is structurally compatible but not nominally typed as PermissionGuardCtx.
      return withPermissionAuth(ctx as unknown as PermissionGuardCtx, "admin.system", async () => {
        const parsed = parsePauseBody(ctx.body,);
        if ("error" in parsed) {
          return jsonError({
            message: parsed.error,
            status: HttpStatus.BadRequest,
            code: ErrorCode.BadRequest,
          },);
        }

        await setGenerationHeld(opts.database, parsed.paused, parsed.reason,);

        try {
          await opts.database
            .insertInto("log_entries",)
            .values({
              ...logEntryEnvelope(6,),
              message: `Generation ${parsed.paused ? "paused" : "resumed"} by operator${
                parsed.reason ? `: ${parsed.reason}` : ""
              }`,
              module: "admin-generation-pause",
              action: parsed.paused ? "generation.pause" : "generation.resume",
              event_type: "admin",
              entity_type: "system",
            },)
            .execute();
        } catch {
          /* audit logging must never crash the action */
        }

        const state = await getGenerationHoldState(opts.database,);
        return jsonResponse({ paused: state.paused, key: state.key, updatedAt: state.updatedAt, },);
      },);
    }, {
      body: t.Object({ paused: t.Boolean(), reason: t.Optional(t.String(),), },),
      response: {
        200: PauseStateResponse,
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        422: ErrorResponse,
      },
    },);
}
