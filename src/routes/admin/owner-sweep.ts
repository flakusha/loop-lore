// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * POST /api/v1/admin/instances/sweep-owner — operator-sanctioned sweep of
 * the in-flight rows ONE retired or renamed instance left behind.
 *
 * Dry-run is the default: the body's `dryRun` is `true` unless it is
 * literally `false`, so an applied run is always an explicit operator act.
 * Gated by `admin.system`; an applied run writes one audit-log row naming the
 * actor, the target slug and the per-store counts (see operator-sweep.ts).
 */
import { type Context, Elysia, t, } from "elysia";
import { resolveInstanceSlugOrNull, } from "../../config/state-dir";
import { getLogger, type Logger, } from "../../logger";
import {
  OWNER_SLUG_MAX_LENGTH,
  type OwnerSweepOutcome,
  type OwnerSweepRejection,
  runOwnerSweep,
} from "../../server/operator-sweep";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, withPermissionAuth, } from "../http-utils";
import type { AdminRouteOpts, } from "./types";

/** Auth fields populated by the global derive; tests inject the same shape. */
interface AuthContext {
  userId: string | null;
  userRole: string | null;
}

/** Request body as validated by {@link OwnerSweepRequest}. */
interface OwnerSweepBody {
  ownerSlug: string;
  dryRun?: boolean;
}

type Ctx = Context & AuthContext & { body: OwnerSweepBody };

/** Route options plus test seams. */
export interface OwnerSweepRouteOpts extends AdminRouteOpts {
  /** Live slug of this instance; defaults to `resolveInstanceSlugOrNull()`. */
  readonly resolveSelfSlug?: () => string | null;
}

const OwnerSweepRequest = t.Object({
  ownerSlug: t.String({ minLength: 1, maxLength: OWNER_SLUG_MAX_LENGTH, },),
  /** Omitted or true: count only. Literally false: apply and audit. */
  dryRun: t.Optional(t.Boolean(),),
},);

const OwnerSweepCounts = t.Object({
  generation_attempts: t.Integer(),
  request_results: t.Integer(),
  scenario_fragments: t.Integer(),
  generation_jobs: t.Integer(),
  background_jobs: t.Integer(),
  harness_queue_turns: t.Integer(),
},);

const OwnerSweepAppliedResponse = t.Object({
  ok: t.Literal(true,),
  applied: t.Boolean(),
  targetSlug: t.String(),
  counts: OwnerSweepCounts,
},);

const OwnerSweepRejectionResponse = t.Object({
  ok: t.Literal(false,),
  rejection: t.Union([t.Literal("invalid_slug",), t.Literal("own_slug",),],),
  message: t.String(),
},);

/** Operator-facing reason per rejection. */
const REJECTION_MESSAGES: Record<OwnerSweepRejection, string> = {
  invalid_slug: "ownerSlug must be 1-128 characters of [A-Za-z0-9._-] and not '.' or '..'",
  own_slug: "Refusing to sweep this instance's own slug — it is not retired",
};

/** Operator-facing route: dry-run by default, applied only on `dryRun: false`. */
export function ownerSweepRoutes(opts: OwnerSweepRouteOpts, prefix = "/api/v1",) {
  const log = (): Logger => getLogger().child({ module: "admin-owner-sweep-route", },);
  const resolveSelfSlug = opts.resolveSelfSlug ?? resolveInstanceSlugOrNull;

  return new Elysia({ name: "admin-owner-sweep", },)
    .post(`${prefix}/admin/instances/sweep-owner`, async (ctx,) => {
      return await withPermissionAuth(ctx as unknown as Ctx, "admin.system", async (userId,) => {
        const body = (ctx as unknown as Ctx).body;
        let outcome: OwnerSweepOutcome;
        try {
          outcome = await runOwnerSweep({
            database: opts.database,
            logger: log(),
            targetSlug: body.ownerSlug,
            selfSlug: resolveSelfSlug(),
            mode: body.dryRun === false ? { mode: "apply", actor: userId, } : { mode: "preview", },
          },);
        } catch (error) {
          // The sweep stopped on a storage failure; surface it, never hide it.
          log().error("operator owner sweep failed", error instanceof Error ? error : new Error(String(error,),),);
          return jsonError({
            message: "Owner sweep failed",
            status: HttpStatus.InternalServerError,
            code: ErrorCode.ServerError,
          },);
        }

        if (outcome.ok) {
          return jsonResponse({ ...outcome, targetSlug: body.ownerSlug, },);
        }

        const status = outcome.rejection === "own_slug" ? HttpStatus.Conflict : HttpStatus.BadRequest;
        return jsonResponse(
          { ok: false, rejection: outcome.rejection, message: REJECTION_MESSAGES[outcome.rejection], },
          status,
        );
      },);
    }, {
      body: OwnerSweepRequest,
      detail: {
        summary: "Fail the in-flight rows of one retired instance",
        description: "Runs the restart sweeps against exactly one owner slug. Dry-run by default: returns the " +
          "per-store counts that would change. With `dryRun: false` the rows are failed, one audit-log entry " +
          "is written, and ownerless rows plus every other slug are left untouched.",
        tags: ["Admin",],
      },
      response: {
        200: OwnerSweepAppliedResponse,
        400: OwnerSweepRejectionResponse,
        403: ErrorResponse,
        409: OwnerSweepRejectionResponse,
        500: ErrorResponse,
      },
    },);
}
