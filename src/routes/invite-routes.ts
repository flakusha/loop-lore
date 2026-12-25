// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared invite routes for chats and worlds. Both surfaces expose the
 * same operator flow — create, list and revoke codes for a target the
 * caller owns (or administers), and redeem a code to join — differing
 * only in the permission model, the service calls, the join side
 * effects and the schemas, so the route shape lives here once and each
 * surface file supplies its configuration.
 */
import type { TSchema, } from "@sinclair/typebox";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { getLogger, } from "../logger";
import { can, } from "../users/permissions";
import { ErrorResponse, } from "../validation/schemas";
import {
  HttpStatus,
  jsonCreated,
  jsonError,
  jsonNoContent,
  jsonResponse,
  notFoundResponse as notFound,
  requireUserId,
} from "./http-utils";
import type { HandlerOpts, } from "./http-utils/handler-context";
import { requestAuth, } from "./http-utils/handler-context";

/** Body the create endpoints accept (both surfaces share the shape). */
interface InviteCreateBodyLike {
  expiresAt?: string | null;
  maxUses?: number | null;
}

/** A normalized create/revoke outcome (both services share the shape). */
type InviteMutationResult<Value = { id: string } | undefined,> =
  | { ok: true; value?: Value }
  | { ok: false; error: { message: string } };

/** A normalized redeem outcome; `targetId` is the chat or world id. */
type InviteRedeemResult =
  | { ok: true; targetId: string; alreadyMember: boolean }
  | { ok: false; error: { code: string; message: string } };

/** Per-surface configuration for {@link inviteRoutes}. */
export interface InviteRouteConfig {
  /** Elysia plugin name. */
  pluginName: string;
  /** Logger child module name. */
  logModule: string;
  /** Surface label used in log lines ("chat", "world"). */
  label: string;
  /** 404 message when the caller may not administer the target. */
  notFoundMessage: string;
  /** Path of the create/list endpoints. */
  targetPath: string;
  /** Path of the revoke endpoint. */
  revokePath: string;
  /** Path of the join endpoint. */
  joinPath: string;
  /** Extract the target id from the route params. */
  targetId: (params: Record<string, string>,) => string;
  /** True when the caller owns the target or is an admin of the surface. */
  hasAccess: (database: Kysely<DB>, targetId: string, userId: string, userRole: string | null,) => Promise<boolean>;
  /** Permission the join endpoint requires, beyond authentication. */
  joinPermission: string;
  /** Key naming the joined target in the join log line and response body. */
  joinIdKey: "chatId" | "worldId";
  /** Body schema for the create endpoint. */
  createBody: TSchema;
  /** Create an invite for the target. */
  create: (
    args: { database: Kysely<DB>; targetId: string; userId: string; body: InviteCreateBodyLike },
  ) => Promise<InviteMutationResult>;
  /** List a target's invites. */
  list: (database: Kysely<DB>, targetId: string,) => Promise<unknown[]>;
  /** Revoke an invite of the target. */
  revoke: (
    args: { database: Kysely<DB>; targetId: string; inviteId: string },
  ) => Promise<InviteMutationResult<undefined>>;
  /** Redeem a code, joining the target. */
  redeem: (args: { database: Kysely<DB>; code: string; userId: string },) => Promise<InviteRedeemResult>;
  /** Side effects after a successful join (e.g. chat key distribution). */
  onJoined?: (database: Kysely<DB>, targetId: string, userId: string,) => Promise<void>;
  /** Params schema for the create endpoint. */
  createParams: TSchema;
  /** Params schema for the list endpoint. */
  listParams: TSchema;
  /** Params schema for the revoke endpoint. */
  revokeParams: TSchema;
  /** Params schema for the join endpoint. */
  joinParams: TSchema;
  /** Response schemas for the create endpoint. */
  createResponse: Record<number, TSchema>;
  /** Response schemas for the list endpoint. */
  listResponse: Record<number, TSchema>;
  /** Response schemas for the revoke endpoint. */
  revokeResponse: Record<number, TSchema>;
  /** Response schemas for the join endpoint. */
  joinResponse: Record<number, TSchema>;
}

/**
 * Build the invite routes for one surface (chats or worlds).
 * @param args - route options, route prefix and per-surface configuration
 * @returns Elysia plugin with the invite endpoints
 */
export function inviteRoutes(
  { cfg, opts, }: { cfg: InviteRouteConfig; opts: HandlerOpts },
) {
  const { database, } = opts;
  const log = () => getLogger().child({ module: cfg.logModule, },);

  async function requireAccess(ctx: unknown, targetId: string, userId: string,): Promise<Response | undefined> {
    const { userRole, } = requestAuth(ctx,);
    return (await cfg.hasAccess(database, targetId, userId, userRole,))
      ? undefined
      : notFound(cfg.notFoundMessage,);
  }

  return (
    new Elysia({ name: cfg.pluginName, },)
      // ── Create ─────────────────────────────────────────────
      .post(
        cfg.targetPath,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const targetId = cfg.targetId(ctx.params,);

          const denied = await requireAccess(ctx, targetId, userId,);
          if (denied) { return denied; }

          const body = ctx.body as InviteCreateBodyLike;
          const result = await cfg.create({ database, targetId, userId, body, },);

          if (!result.ok) {
            return jsonError({ message: result.error.message, status: HttpStatus.BadRequest, },);
          }

          log().info(`Created ${cfg.label} invite`, { [cfg.joinIdKey]: targetId, inviteId: result.value?.id, },);
          return jsonCreated(result.value,);
        },
        {
          params: cfg.createParams,
          body: cfg.createBody,
          response: { ...cfg.createResponse, 422: ErrorResponse, },
        },
      )
      // ── List ───────────────────────────────────────────────
      .get(
        cfg.targetPath,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const targetId = cfg.targetId(ctx.params,);

          const denied = await requireAccess(ctx, targetId, userId,);
          if (denied) { return denied; }

          const invites = await cfg.list(database, targetId,);
          return jsonResponse({ data: invites, },);
        },
        { params: cfg.listParams, response: { ...cfg.listResponse, 422: ErrorResponse, }, },
      )
      // ── Revoke ─────────────────────────────────────────────
      .delete(
        cfg.revokePath,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }
          const targetId = cfg.targetId(ctx.params,);
          const { inviteId, } = ctx.params as { inviteId: string };

          const denied = await requireAccess(ctx, targetId, userId,);
          if (denied) { return denied; }

          const result = await cfg.revoke({ database, targetId, inviteId, },);
          if (!result.ok) {
            return jsonError({ message: result.error.message, status: HttpStatus.NotFound, },);
          }

          log().info(`Revoked ${cfg.label} invite`, { [cfg.joinIdKey]: targetId, inviteId, },);
          return jsonNoContent();
        },
        { params: cfg.revokeParams, response: { ...cfg.revokeResponse, 422: ErrorResponse, }, },
      )
      // ── Join ───────────────────────────────────────────────
      .post(
        cfg.joinPath,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          if (!can((ctx as { userRole?: string | null }).userRole, cfg.joinPermission,)) {
            return jsonError({
              message: (ctx as { t?: (k: string,) => string }).t?.("errors.forbidden",) ?? "Forbidden",
              status: HttpStatus.Forbidden,
            },);
          }

          const code = (ctx.params as { code: string }).code;

          const outcome = await cfg.redeem({ database, code, userId, },);
          if (!outcome.ok) {
            const status = outcome.error.code === "not_found" || outcome.error.code === "revoked"
              ? HttpStatus.NotFound
              : (outcome.error.code === "expired" || outcome.error.code === "used_up"
                ? HttpStatus.Gone
                : HttpStatus.BadRequest);

            return jsonError({ message: outcome.error.message, status, },);
          }

          await cfg.onJoined?.(database, outcome.targetId, userId,);

          log().info(`User joined ${cfg.label} via invite`, {
            [cfg.joinIdKey]: outcome.targetId,
            userId,
            alreadyMember: outcome.alreadyMember,
          },);

          return jsonResponse({ [cfg.joinIdKey]: outcome.targetId, alreadyMember: outcome.alreadyMember, },);
        },
        {
          params: cfg.joinParams,
          response: { ...cfg.joinResponse, 422: ErrorResponse, },
        },
      )
  );
}
