// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { getLogger, type Logger, } from "../../logger";
import { canAccessNsfw, } from "../../middleware/nsfw-gate/access";
import { checkNsfwWithConsent, } from "../../middleware/nsfw-gate/consent";
import { checkActorOwnership, } from "../actor-auth";
import { forbiddenResponse, jsonError, unauthorizedResponse, } from "../http-utils";
import type { AuthFields, } from "../http-utils/handler-context";

/**
 * Logger bound to the NSFW routes module namespace.
 * @returns the nsfw-routes-namespaced child logger
 */
function log(): Logger {
  return getLogger().child({ module: "nsfw-routes", },);
}

export { log, };

/** Minimal Elysia context shape for NSFW route access checks. */
export interface NsfwRouteAccessContext {
  /** Role from the session (admin/solo/users). */
  userRole?: string | null;
  /** i18n translation function, if wired. */
  t?: (key: string, ...args: unknown[]) => string;
}

/** Failure reason for {@link requireNsfwActorAccess} / {@link requireNsfwRouteAccess}. */
export type NsfwRouteAccessFailure =
  | "auth_required"
  | "nsfw_disabled"
  | "age_gate_not_accepted"
  | "underage"
  | "invalid_birth_date"
  | "user_not_found"
  | "blocked"
  | "banned"
  | "consent_required"
  | "consent_revoked"
  | "participant_blocked"
  | "predefined";

/**
 * Normalize a gate reason (which may be a dynamic string such as
 * `underage:17`) into the stable {@link NsfwRouteAccessFailure} union.
 * @param reason
 */
export function toNsfwRouteAccessFailure(reason: string | undefined,): NsfwRouteAccessFailure {
  if (!reason) { return "predefined"; }
  if (reason.startsWith("underage:",)) { return "underage"; }
  return reason as NsfwRouteAccessFailure;
}

/**
 * Require the caller to own `targetActor` (or be admin/solo). Returns userId on success, else a Response.
 * Callers pass the auth fields they already parsed via `requestAuth(ctx)` — the
 * helper never re-derives them from the raw context.
 * @param database
 * @param targetActor
 * @param auth - auth fields the caller already parsed (`requestAuth(ctx)`)
 * @returns {Promise<string | Response>}
 */
export async function requireNsfwActorAccess(
  database: Kysely<DB>,
  targetActor: string,
  auth: AuthFields,
): Promise<string | Response> {
  const userId = auth.userId;
  if (!userId) {
    return unauthorizedResponse(auth.t?.("errors.unauthorized",) ?? "Unauthorized",);
  }

  const ok = await checkActorOwnership(database, targetActor, userId, auth.userRole ?? null,);
  if (!ok) { return forbiddenResponse(); }
  return userId;
}

/**
 * N2 authZ helper — layered on top of ownership:
 * - always authN (`requireUserId`)
 * - always base NSFW access (`canAccessNsfw`: config + age gate + min age)
 * - when `chatId` + `actorId` are supplied: persisted consent per (user, chat)
 *
 * Returns `{ ok: true, userId }` on success, or a `{ ok: false, reason }`
 * failure that the caller converts to a 401/403. Never mutates state on
 * denial — the caller returns the refusal before any roll/mutation.
 * @param database
 * @param config
 * @param userId
 * @param opts
 * @param opts.chatId - chat scope for the persisted consent ledger
 * @param opts.actorId - actor whose content rating gates the consent check
 * @returns {Promise<{ ok: true; userId: string; } | { ok: false; reason: NsfwRouteAccessFailure; }>}
 */
export async function requireNsfwRouteAccess(
  database: Kysely<DB>,
  config: Config,
  userId: string,
  opts: { chatId?: string | null; actorId?: string | null } = {},
): Promise<{ ok: true; userId: string } | { ok: false; reason: NsfwRouteAccessFailure }> {
  const base = await canAccessNsfw(database, config, userId,);
  if (!base.allowed) {
    return { ok: false, reason: toNsfwRouteAccessFailure(base.reason,), };
  }

  // Consent only applies at actor-targeted surfaces where a chat is present.
  if (opts.chatId && opts.actorId) {
    const gate = await checkNsfwWithConsent({
      database,
      config,
      userId,
      chatId: opts.chatId,
      actorId: opts.actorId,
    },);

    if (!gate.allowed) {
      return { ok: false, reason: toNsfwRouteAccessFailure(gate.reason,), };
    }
  }

  return { ok: true, userId, };
}

/**
 * Verify the caller may mutate the given NSFW target actor. A target is
 * allowed when it is owned by the caller (or admin/solo/tester via
 * `checkActorOwnership`) OR, when a `chatId` is supplied, it is a
 * participant in that chat. Prevents cross-user state mutation via
 * `targetActorId`/`targetId`/`participants` body fields. An empty
 * targetActor is denied outright (deny-on-empty); callers with an
 * optional target must guard emptiness themselves before calling.
 * @param database
 * @param targetActor
 * @param userId
 * @param userRole
 * @param chatId
 * @returns {Promise<boolean>}
 */
export async function checkNsfwTargetAccess(
  database: Kysely<DB>,
  targetActor: string,
  userId: string,
  userRole: string | null,
  chatId: string | null,
): Promise<boolean> {
  if (!targetActor) { return false; }
  if (await checkActorOwnership(database, targetActor, userId, userRole,)) {
    return true;
  }

  if (!chatId) { return false; }

  {
    const row = await database
      .selectFrom("chat_participants",)
      .select("actor_id",)
      .where("chat_id", "=", chatId,)
      .where("actor_id", "=", targetActor,)
      .executeTakeFirst();

    if (row) { return true; }
  }

  return false;
}

/**
 * Convert a {@link NsfwRouteAccessFailure} into an HTTP response.
 * @param reason
 * @returns {Response}
 */
export function nsfwAccessErrorResponse(reason: NsfwRouteAccessFailure,): Response {
  if (reason === "auth_required") {
    return jsonError("Authentication required", 401,);
  }

  return jsonError(`NSFW access denied: ${reason}`, 403,);
}
