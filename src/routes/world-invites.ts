// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * World Invite Routes
 *
 * Create, list, revoke, and redeem world invite codes. Redeeming a world
 * invite joins the user to the world (inserts a `world_members` row),
 * granting access to unlisted/private worlds. Creating/list/revoking is
 * owner-or-admin; joining requires only authentication.
 *
 * The route shape is shared with chat invites in `./invite-routes`.
 */
import { t, } from "elysia";
import type { Kysely, } from "kysely";
import {
  createWorldInvite,
  listWorldInvites,
  redeemWorldInvite,
  revokeWorldInvite,
} from "../chat/world-invites";
import type { DB, } from "../db/schema";
import { can, } from "../users/permissions";
import {
  ErrorResponse,
  Id,
  InviteCreateBody,
  InviteJoinParams,
  SuccessResponse,
  WorldInviteParams,
} from "../validation/schemas";
import type { HandlerOpts, } from "./http-utils/handler-context";
import { inviteRoutes, } from "./invite-routes";

/**
 * True if the user owns the world or is an admin.
 * @param database
 * @param worldId
 * @param userId
 * @param userRole
 */
async function isWorldOwner(
  database: Kysely<DB>,
  worldId: string,
  userId: string,
  userRole: string | null,
): Promise<boolean> {
  const world = await database
    .selectFrom("worlds",)
    .select("owner_id",)
    .where("id", "=", worldId,)
    .executeTakeFirst();

  return Boolean(world,) && (world!.owner_id === userId || can(userRole, "admin.world",));
}

/**
 * @param opts
 * @param prefix
 * @returns Elysia plugin with the world invite endpoints
 */
export function worldInvitesRoutes(opts: HandlerOpts, prefix = "/api",) {
  const worldIdParams = t.Object({ worldId: Id, },);

  return inviteRoutes({
    cfg: {
      pluginName: "world-invites",
      logModule: "world-invites",
      label: "world",
      notFoundMessage: "World not found",
      targetPath: `${prefix}/worlds/:worldId/invites`,
      revokePath: `${prefix}/worlds/:worldId/invites/:inviteId`,
      joinPath: `${prefix}/world-invites/:code/join`,
      targetId: (params,) => (params as { worldId: string }).worldId,
      hasAccess: isWorldOwner,
      joinPermission: "world.join",
      joinIdKey: "worldId",
      createBody: InviteCreateBody,
      create: async ({ database, targetId: worldId, userId, body, },) => {
        const result = await createWorldInvite(database, {
          worldId,
          createdBy: userId,
          expiresAt: body.expiresAt ?? null,
          maxUses: body.maxUses ?? null,
        },);

        return result.ok ? { ok: true, value: result.value, } : { ok: false, error: result.error, };
      },
      list: (database, worldId,) => listWorldInvites(database, worldId,),
      revoke: async ({ database, targetId: worldId, inviteId, },) => {
        const result = await revokeWorldInvite(database, worldId, inviteId,);
        return result.ok ? { ok: true, } : { ok: false, error: result.error, };
      },
      redeem: async ({ database, code, userId, },) => {
        const outcome = await redeemWorldInvite(database, { code, actorId: userId, },);
        return outcome.ok
          ? { ok: true, targetId: outcome.worldId, alreadyMember: outcome.alreadyMember, }
          : { ok: false, error: outcome.error, };
      },
      createParams: worldIdParams,
      listParams: worldIdParams,
      revokeParams: WorldInviteParams,
      joinParams: InviteJoinParams,
      createResponse: {
        201: t.Object({
          id: t.String(),
          worldId: t.String(),
          code: t.String(),
          createdBy: t.Union([t.String(), t.Null(),],),
          createdAt: t.String(),
          expiresAt: t.Union([t.String(), t.Null(),],),
          maxUses: t.Union([t.Number(), t.Null(),],),
          uses: t.Number(),
          status: t.UnionEnum(["active", "revoked", "expired", "exhausted",],),
        },),
        400: ErrorResponse,
        401: ErrorResponse,
        404: ErrorResponse,
      },
      listResponse: { 200: SuccessResponse, 401: ErrorResponse, 404: ErrorResponse, },
      revokeResponse: { 204: t.Void(), 401: ErrorResponse, 404: ErrorResponse, },
      joinResponse: {
        200: t.Object({ worldId: t.String(), alreadyMember: t.Boolean(), },),
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        410: ErrorResponse,
      },
    },
    opts,
  },);
}
