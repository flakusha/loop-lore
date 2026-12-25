// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared guard/scope/error helpers for the harness project routes
 * (pure move out of `projects.ts`; see that facade for route behavior).
 */
import { t, } from "elysia";
import type { Kysely, } from "kysely";
import { sql, } from "kysely";
import { basename, } from "node:path";
import type { DB, } from "../../db/schema";
import { type PermissionCtx, requirePermission, } from "../../middleware/permissions";
import { toPrincipalKind, } from "../../middleware/principal-kind";
import {
  type InstanceProjectCaller,
  projectInScope,
  type ProjectScope,
} from "../../projects/project-service";
import { can, } from "../../users/permissions";
import { ErrorCode, HttpStatus, jsonError, } from "../http-utils";

/** Wire shape of one summary (service type serialized verbatim). */
export const summaryBody = t.Any();

/** True only for an explicit `?probe=1` (forces a live probe). */
export function probeForced(ctx: unknown,): boolean {
  return (ctx as { query?: { probe?: unknown } }).query?.probe === "1";
}

const adminOnly = requirePermission("admin.system",);

/** Ctx fields the guard/scope resolution reads (derive population varies by mount). */
export interface ScopedCtx extends PermissionCtx {
  principalKind?: unknown;
  credentialId?: string | null;
}

/**
 * D-3 guard: admin (`admin.system`) proceeds; any other caller carrying a
 * resolved principal kind (narrowed fail-closed via `toPrincipalKind`)
 * proceeds to the scoped handlers; no kind falls through to 403.
 */
export async function projectGuard(ctx: ScopedCtx,): Promise<Response | undefined> {
  if (can(ctx.userRole, "admin.system",)) { return; }
  if (typeof ctx.principalKind === "string" && toPrincipalKind(ctx.principalKind,) !== null) {
    return;
  }

  return adminOnly(ctx,);
}

const EMPTY_SCOPE: ProjectScope = { worktreeRefs: new Set(), worktreeAbsPaths: new Set(), };

/**
 * Resolve the caller's project scope (undefined = unrestricted):
 * admin/internal-service all; user/user-worktree via the active
 * `user_worktree_grants` row (migration 028, expiry/revocation in SQL);
 * external-agent via live `rsi_agent_worktrees` rows for its credential.
 * No usable grant source resolves to the empty scope (deny-by-default).
 */
async function resolveProjectScope(
  database: Kysely<DB>,
  ctx: ScopedCtx,
): Promise<ProjectScope | undefined> {
  if (can(ctx.userRole, "admin.system",)) { return undefined; }
  const kind = typeof ctx.principalKind === "string" ? toPrincipalKind(ctx.principalKind,) : null;
  switch (kind) {
    case "internal-service":
      return undefined;
    case "user":
    case "user-worktree": {
      if (!ctx.userId) { return EMPTY_SCOPE; }
      const row = await database
        .selectFrom("user_worktree_grants",)
        .select("worktree_ref",)
        .where("user_id", "=", ctx.userId,)
        .where("revoked_at", "is", null,)
        .where((eb,) =>
          eb.or([
            eb("expires_at", "is", null,),
            eb("expires_at", ">", sql<string>`datetime('now')`,),
          ],)
        )
        .executeTakeFirst();

      return row === undefined
        ? EMPTY_SCOPE
        : { worktreeRefs: new Set([row.worktree_ref,],), worktreeAbsPaths: new Set(), };
    }

    case "external-agent": {
      if (!ctx.credentialId) { return EMPTY_SCOPE; }
      const rows = await database
        .selectFrom("rsi_agent_worktrees",)
        .select("path",)
        .where("token_id", "=", ctx.credentialId,)
        .where("removed_at", "is", null,)
        .execute();

      return {
        worktreeRefs: new Set(rows.map((r,) => basename(r.path,)),),
        worktreeAbsPaths: new Set(rows.map((r,) => r.path),),
        stripCommonDir: true,
      };
    }

    default:
      return EMPTY_SCOPE;
  }
}

/** Scope for a handler ctx (handler ctx types do not carry the derive fields). */
export function scopeFor(database: Kysely<DB>, ctx: unknown,): Promise<ProjectScope | undefined> {
  return resolveProjectScope(database, ctx as ScopedCtx,);
}

/** 404 body, indistinguishable for missing vs out-of-scope projects. */
export function projectNotFound(projectId: string,): ReturnType<typeof jsonError> {
  return jsonError({
    message: `Project "${projectId}" not found`,
    status: HttpStatus.NotFound,
    code: ErrorCode.NotFound,
  },);
}

/**
 * Whether the registered project is visible under `scope`, from cached
 * registry rows only (no live probe — enrolment must not probe git).
 * Unknown project and out-of-scope both read false (the route 404s).
 */
export async function projectVisible(
  database: Kysely<DB>,
  projectId: string,
  scope: ProjectScope | undefined,
): Promise<boolean> {
  const project = await database
    .selectFrom("projects",)
    .select("id",)
    .where("id", "=", projectId,)
    .executeTakeFirst();

  if (project === undefined) { return false; }
  if (scope === undefined) { return true; }

  const rows = await database
    .selectFrom("project_worktrees",)
    .select("abs_path",)
    .where("project_id", "=", projectId,)
    .execute();

  return projectInScope(scope, rows.map((r,) => ({ ref: basename(r.abs_path,), absPath: r.abs_path, })),);
}

/**
 * D-5 write gate: admin/internal-service/external-agent may enrol;
 * granted user kinds are read-only and get 403 (enrol is a write).
 * External-agent project scope is re-checked per request below, so an
 * out-of-scope project still reads 404, never 403.
 */
export function writeKindError(ctx: ScopedCtx,): Response | undefined {
  if (can(ctx.userRole, "admin.system",)) { return undefined; }
  const kind = typeof ctx.principalKind === "string" ? toPrincipalKind(ctx.principalKind,) : null;
  if (kind === "internal-service" || kind === "external-agent") { return undefined; }
  return jsonError({
    message: "Forbidden",
    status: HttpStatus.Forbidden,
    code: ErrorCode.Forbidden,
  },);
}

/**
 * Enrolment-lifecycle caller (D-5 hardening): the credential the enroling
 * principal owns the row with. External-agent callers carry their
 * server-resolved token row id (`credentialId`, minted by the llra_/llri_
 * seams); JWT admin and internal-service carry none (null) and bypass
 * binding — they may enrol over any row and rebind it. Other kinds never
 * reach the service (`writeKindError` 403s them first); the legacy unbound
 * default is returned for completeness.
 */
export function callerFor(ctx: ScopedCtx,): InstanceProjectCaller {
  if (can(ctx.userRole, "admin.system",)) {
    return { credentialId: ctx.credentialId ?? null, bypassCredentialBinding: true, };
  }

  const kind = typeof ctx.principalKind === "string" ? toPrincipalKind(ctx.principalKind,) : null;
  if (kind === "internal-service") {
    return { credentialId: ctx.credentialId ?? null, bypassCredentialBinding: true, };
  }

  if (kind === "external-agent") { return { credentialId: ctx.credentialId ?? null, }; }

  return { credentialId: null, bypassCredentialBinding: true, };
}

/** Request body as a record; non-object bodies read as empty (validation 422s). */
export function bodyRecord(ctx: unknown,): Record<string, unknown> {
  const body = (ctx as { body?: unknown }).body;
  return typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
}

/** 422 for a bounded-input validation failure (D-5 instanceId/caps). */
export function validationError(message: string,): ReturnType<typeof jsonError> {
  return jsonError({
    message,
    status: HttpStatus.UnprocessableEntity,
    code: ErrorCode.ValidationError,
  },);
}

/** 404 for a heartbeat/revoke naming no enrolment row. */
export function instanceNotFound(projectId: string, instanceId: string,): ReturnType<typeof jsonError> {
  return jsonError({
    message: `Instance "${instanceId}" is not enrolled in project "${projectId}"`,
    status: HttpStatus.NotFound,
    code: ErrorCode.NotFound,
  },);
}
