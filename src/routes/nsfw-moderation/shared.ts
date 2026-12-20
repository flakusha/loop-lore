// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NSFW Moderation — shared auth guards, logger, and extracted body/query
 * schemas shared across the sub-plugin route modules.
 */
import { t, } from "elysia";
import { getLogger, type Logger, } from "../../logger";
import { NSFWContentRating, } from "../../schemas";
import { can, } from "../../users/permissions";
import { forbiddenResponse, internalError, jsonError, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";

/**
 * @returns {Logger}
 */
export function log(): Logger {
  return getLogger().child({ module: "nsfw-moderation-routes", },);
}

/**
 * Driver/infra failures carry SQL text, table/column names, or fs paths in
 * their message (and usually a string `code`) — never echo those to a
 * client. The moderation service throws plain curated domain Errors,
 * which carry neither.
 * @param error
 * @returns {boolean}
 */
function isInfraError(error: unknown,): boolean {
  if (!(error instanceof Error)) { return true; }
  if ("code" in error && typeof error.code === "string" && error.code !== "") { return true; }
  return /sqlite|constraint failed|no such (table|column)|database is locked|disk i\/o/i.test(error.message,);
}

/**
 * Answer a failed moderation write: curated service denials keep their
 * message at 400; infra failures are logged and answered with a generic
 * 500 so driver text never reaches the wire.
 * @param operation
 * @param error
 * @returns {Response}
 */
export function moderationClientError(operation: string, error: unknown,): Response {
  if (isInfraError(error,)) { return internalError(log(), operation, error,); }
  return jsonError({ message: error instanceof Error ? error.message : "Request failed", status: 400, },);
}

/**
 * Logged generic 500 for failed moderation reads — the wire never
 * carries the caught message.
 * @param operation
 * @param error
 * @returns {Response}
 */
export function moderationServerError(operation: string, error: unknown,): Response {
  return internalError(log(), operation, error,);
}

/**
 * Require an authenticated admin caller. Returns userId on success, else a Response.
 * @param ctx
 * @returns {string | Response}
 */
export function requireAdmin(ctx: unknown,): string | Response {
  const userId = requireUserId(ctx,);
  if (typeof userId !== "string") { return userId; }
  if (!can(requestAuth(ctx,).userRole, "admin.system",)) {
    return forbiddenResponse();
  }

  return userId;
}

/**
 * Require the elevated `admin.users` capability — granted to admin/solo/tester
 * but NOT moderator. Used for destructive user-data operations (GDPR
 * delete-user-data) where a single admin should not be able to act alone.
 *
 * Returns userId on success, else a 403 Response.
 * @param ctx
 * @returns {string | Response}
 */
export function requireAdminUsers(ctx: unknown,): string | Response {
  const userId = requireUserId(ctx,);
  if (typeof userId !== "string") { return userId; }
  if (!can(requestAuth(ctx,).userRole, "admin.users",)) {
    return forbiddenResponse();
  }

  return userId;
}

/**
 * Require an authenticated moderator (or admin) for read-only review
 * surfaces: flag queue, mod-action audit log.
 *
 * `moderation.review` is granted to the `moderator` role; `admin.system`
 * is held by `admin`/`solo`/`tester`. Both pass; everyone else is
 * denied so the read surface cannot leak via viewer/bot/guest.
 *
 * Returns userId on success, else a 403 Response.
 * @param ctx
 * @returns {string | Response}
 */
export function requireModerationReview(ctx: unknown,): string | Response {
  const userId = requireUserId(ctx,);
  if (typeof userId !== "string") { return userId; }
  if (!can(requestAuth(ctx,).userRole, "moderation.review",) && !can(requestAuth(ctx,).userRole, "admin.system",)) {
    return forbiddenResponse();
  }

  return userId;
}

/**
 * Require an authenticated moderator (or admin) for write moderation
 * actions: block / ban / shadow users, resolve flags, set content-rating
 * overrides on chat/world.
 *
 * `moderation.action` is granted to the `moderator` role;
 * `admin.system` is held by `admin`/`solo`/`tester`. Both pass;
 * everyone else is denied.
 *
 * Returns userId on success, else a 403 Response.
 * @param ctx
 * @returns {string | Response}
 */
export function requireModerationAction(ctx: unknown,): string | Response {
  const userId = requireUserId(ctx,);
  if (typeof userId !== "string") { return userId; }
  if (!can(requestAuth(ctx,).userRole, "moderation.action",) && !can(requestAuth(ctx,).userRole, "admin.system",)) {
    return forbiddenResponse();
  }

  return userId;
}

/**
 * Require the caller to be the target user themselves, or an admin.
 * @param ctx
 * @param targetUserId
 * @returns {string | Response}
 */
export function requireOwnOrAdmin(ctx: unknown, targetUserId: string,): string | Response {
  const userId = requireUserId(ctx,);
  if (typeof userId !== "string") { return userId; }
  if (targetUserId !== userId && !can(requestAuth(ctx,).userRole, "admin.system",)) {
    return forbiddenResponse();
  }

  return userId;
}

/** Reject any extra fields on body schemas (e.g. `performedBy` impersonation attempts). */
const CLOSED = { additionalProperties: false, };

export const userIdParam = t.Object({ userId: t.String(), },);
export const updatePrefsBody = t.Object({
  nsfwEnabled: t.Optional(t.Boolean(),),
  // Trust boundary for the rating vocabulary: only the core enum is accepted.
  // The DB column stays free text (legacy rows); enforcement maps unknown
  // persisted values to NSFW_MILD in middleware/nsfw-gate/consent.ts.
  maxRating: t.Optional(t.Enum(NSFWContentRating,),),
  nsfwBlurMedia: t.Optional(t.Boolean(),),
},);
export const blockBody = t.Object({
  targetUserId: t.String(),
  reason: t.String(),
}, CLOSED,);
export const modBody = t.Object({
  targetUserId: t.String(),
  reason: t.String(),
}, CLOSED,);
export const unblockBody = t.Object({ targetUserId: t.String(), }, CLOSED,);
export const flagBody = t.Object({
  contentType: t.String(),
  contentId: t.String(),
  chatId: t.Optional(t.String(),),
  worldId: t.Optional(t.String(),),
  flagReason: t.String(),
  description: t.Optional(t.String(),),
}, CLOSED,);
export const flagQuery = t.Object({
  status: t.Optional(t.String(),),
  limit: t.Optional(t.String(),),
  offset: t.Optional(t.String(),),
}, CLOSED,);
export const resolveFlagBody = t.Object({
  resolution: t.String(),
  status: t.Union([t.Literal("resolved",), t.Literal("dismissed",), t.Literal("confirmed",),],),
}, CLOSED,);
export const auditQuery = t.Object({
  limit: t.Optional(t.String(),),
  offset: t.Optional(t.String(),),
},);
