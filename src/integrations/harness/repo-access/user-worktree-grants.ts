// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * repo-access/user-worktree-grants.ts — the server-side worktree assignment
 * store. Admin routes write it; the chat command hook reads it keyed by the
 * server-derived user id. Only bare refs are persisted: no caller path enters
 * this module, and no path leaves it. resolveTurnWorktreeRoot remains the
 * single path validator and still confines the built path to <repo>/tree/.
 */
import { type Kysely, type Selectable, sql, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { DB, } from "../../../db/schema";
import { parseExpiryMs, toDate, } from "../../../utils/date";
import { isTurnWorktreeRef, } from "./principal-scope";

/** One grant as callers see it: identity and timestamps, never a path. */
export interface UserWorktreeGrant {
  readonly id: string;
  readonly userId: string;
  readonly worktreeRef: string;
  readonly grantedBy: string;
  readonly grantedAt: string;
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
  readonly revokedBy: string | null;
}

/** Outcome of a grant write or revocation — a Result, never a throw. */
export type GrantMutationResult =
  | { ok: true; grant: UserWorktreeGrant }
  | {
    ok: false;
    code: "worktree_ref_invalid" | "user_not_found" | "admin_not_found" | "grant_conflict" | "expires_at_invalid";
    message: string;
  };

type MutateCode = Exclude<GrantMutationResult, { ok: true }>["code"];

function fail(code: MutateCode, message: string,): GrantMutationResult {
  return { ok: false, code, message, };
}

/** Map a stored row to the public grant shape. */
function toGrant(row: Selectable<DB["user_worktree_grants"]>,): UserWorktreeGrant {
  return {
    id: row.id,
    userId: row.user_id,
    worktreeRef: row.worktree_ref,
    grantedBy: row.granted_by,
    grantedAt: row.granted_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    revokedBy: row.revoked_by,
  };
}

/** Whether a user id resolves to a real row (FK errors are not a user API). */
async function hasUser(database: Kysely<DB>, userId: string,): Promise<boolean> {
  return await database
    .selectFrom("users",)
    .select("id",)
    .where("id", "=", userId,)
    .executeTakeFirst() !== undefined;
}

/**
 * Insert one active grant. The partial UNIQUE index is the final arbiter of
 * "one active grant per user"; the pre-read only gives a typed refusal.
 */
export async function grantUserWorktree(
  database: Kysely<DB>,
  input: {
    readonly userId: string;
    readonly worktreeRef: string;
    readonly grantedBy: string;
    readonly expiresAt?: string | null;
  },
): Promise<GrantMutationResult> {
  if (!isTurnWorktreeRef(input.worktreeRef,)) {
    return fail("worktree_ref_invalid", "worktree ref must be a single segment",);
  }

  // Normalize a caller-supplied expiry at the service choke point: the SQL
  // liveness check compares TEXT against `datetime(\x27now\x27)` (UTC
  // \x27YYYY-MM-DD HH:MM:SS\x27), so an ISO string with a trailing zone or an
  // already-passed same-day ISO instant must be converted or it stays live
  // past its moment. Unparseable input is refused, not stored verbatim.
  let expiresAt: string | null = null;
  if (input.expiresAt != null) {
    const ms = parseExpiryMs(input.expiresAt,);
    if (ms === null) {
      return fail("expires_at_invalid", "expires_at must be a parseable date/time string",);
    }

    expiresAt = toDate(ms,).toISOString().slice(0, 19,).replace("T", " ",);
  }

  if (!await hasUser(database, input.userId,)) {
    return fail("user_not_found", "user does not exist",);
  }

  if (!await hasUser(database, input.grantedBy,)) {
    return fail("admin_not_found", "granting admin does not exist",);
  }

  const active = await database
    .selectFrom("user_worktree_grants",)
    .select("id",)
    .where("user_id", "=", input.userId,)
    .where("revoked_at", "is", null,)
    .executeTakeFirst();

  if (active) { return fail("grant_conflict", "user already has an active grant",); }

  const row = await database
    .insertInto("user_worktree_grants",)
    .values({
      id: randomUUID(),
      user_id: input.userId,
      worktree_ref: input.worktreeRef,
      granted_by: input.grantedBy,
      expires_at: expiresAt,
    },)
    .returningAll()
    .executeTakeFirstOrThrow();

  return { ok: true, grant: toGrant(row,), };
}

/** Explicitly revoke one user's active grant, keeping the row for audit. */
export async function revokeUserWorktree(
  database: Kysely<DB>,
  input: {
    readonly userId: string;
    readonly worktreeRef: string;
    readonly revokedBy: string;
  },
): Promise<GrantMutationResult> {
  if (!isTurnWorktreeRef(input.worktreeRef,)) {
    return fail("worktree_ref_invalid", "worktree ref must be a single segment",);
  }

  if (!await hasUser(database, input.userId,)) {
    return fail("user_not_found", "user does not exist",);
  }

  if (!await hasUser(database, input.revokedBy,)) {
    return fail("admin_not_found", "revoking admin does not exist",);
  }

  const row = await database
    .updateTable("user_worktree_grants",)
    .set({ revoked_at: sql<string>`datetime('now')`, revoked_by: input.revokedBy, },)
    .where("user_id", "=", input.userId,)
    .where("worktree_ref", "=", input.worktreeRef,)
    .where("revoked_at", "is", null,)
    .returningAll()
    .executeTakeFirst();

  if (!row) { return fail("grant_conflict", "no active grant matches that user and ref",); }

  return { ok: true, grant: toGrant(row,), };
}

/** All grants for one user, oldest first (revoked rows included for audit). */
export async function listUserWorktreeGrants(
  database: Kysely<DB>,
  userId: string,
): Promise<{ ok: true; grants: readonly UserWorktreeGrant[] }> {
  const rows = await database
    .selectFrom("user_worktree_grants",)
    .selectAll()
    .where("user_id", "=", userId,)
    .orderBy("granted_at", "asc",)
    .execute();

  return { ok: true, grants: rows.map((row,) => toGrant(row,)), };
}

/** Inputs for {@link resolveUserWorktreeGrant}; userId is server-derived. */
export interface ResolveUserWorktreeGrantInput {
  readonly database: Kysely<DB>;
  readonly userId: string;
  readonly worktreeRef: string;
}

/** Outcome of the chat hook's read; the grant carries no path. */
export type UserWorktreeGrantResolution =
  | { ok: true; grant: UserWorktreeGrant }
  | {
    ok: false;
    code: "no_active_grant" | "worktree_ref_invalid" | "worktree_mismatch";
    message: string;
  };

/**
 * Read one live grant for a server-derived user and bare ref. Expiry and
 * revocation are checked in SQL, so a stale row can never authorize a turn.
 */
export async function resolveUserWorktreeGrant(
  input: ResolveUserWorktreeGrantInput,
): Promise<UserWorktreeGrantResolution> {
  if (!isTurnWorktreeRef(input.worktreeRef,)) {
    return { ok: false, code: "worktree_ref_invalid", message: "worktree ref must be a single segment", };
  }

  const row = await input.database
    .selectFrom("user_worktree_grants",)
    .selectAll()
    .where("user_id", "=", input.userId,)
    .where("revoked_at", "is", null,)
    .where((eb,) =>
      eb.or([
        eb("expires_at", "is", null,),
        eb("expires_at", ">", sql<string>`datetime('now')`,),
      ],)
    )
    .executeTakeFirst();

  if (!row) {
    return { ok: false, code: "no_active_grant", message: "no active grant for this user", };
  }

  if (row.worktree_ref !== input.worktreeRef) {
    return { ok: false, code: "worktree_mismatch", message: "grant is for a different worktree", };
  }

  return { ok: true, grant: toGrant(row,), };
}
