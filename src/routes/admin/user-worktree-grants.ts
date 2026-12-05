// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin CRUD for server-issued user worktree grants (harness cwd).
 *
 *   POST   /admin/user-worktree-grants
 *   DELETE /admin/user-worktree-grants/:userId/:worktreeRef
 *   GET    /admin/user-worktree-grants/:userId
 *
 * No user-facing route: the command path keys its lookup on the
 * server-derived principal.userId, and worktreeRef is a bare ref validated by
 * the service. `grantedBy`/`revokedBy` are ALWAYS the authenticated admin,
 * never a request field. Same admin triple as agent-tokens.ts.
 */
import { type Context, Elysia, t, } from "elysia";
import {
  type GrantMutationResult,
  grantUserWorktree,
  listUserWorktreeGrants,
  revokeUserWorktree,
} from "../../integrations/harness/repo-access/user-worktree-grants";
import { can, } from "../../users/permissions";
import {
  badRequestResponse,
  conflictResponse,
  forbiddenResponse,
  jsonResponse,
  requireUserId,
} from "../http-utils";
import type { AdminRouteOpts, } from "./types";

interface AuthContext {
  userId: string | null;
  userRole: string | null;
}
type Ctx = Context & AuthContext;

const GrantBody = t.Object({
  userId: t.String(),
  worktreeRef: t.String(),
  expiresAt: t.Optional(t.String(),),
},);

const GrantParams = t.Object({ userId: t.String(), worktreeRef: t.String(), },);
const UserParams = t.Object({ userId: t.String(), },);

const GrantSchema = t.Object({
  id: t.String(),
  userId: t.String(),
  worktreeRef: t.String(),
  grantedBy: t.String(),
  grantedAt: t.String(),
  expiresAt: t.Nullable(t.String(),),
  revokedAt: t.Nullable(t.String(),),
  revokedBy: t.Nullable(t.String(),),
},);

const GrantEnvelope = t.Object({ data: t.Object({ grant: GrantSchema, },), },);
const GrantListEnvelope = t.Object({ data: t.Object({ grants: t.Array(GrantSchema,), },), },);

type GrantError = Extract<GrantMutationResult, { ok: false }>;

/** Service failure codes become typed HTTP errors; unknown IDs are not pre-checked. */
function grantErrorResponse(result: GrantError,): Response {
  if (result.code === "grant_conflict" || result.code === "admin_not_found") {
    return conflictResponse(result.message,);
  }

  return badRequestResponse(result.message,);
}

/**
 * Admin worktree-grant plugin mounted on the v1 admin surface.
 * @param opts - shared admin database/config options
 * @param prefix - mount prefix (production: `/api/v1`)
 * @returns the Elysia plugin
 */
export function userWorktreeGrantRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  const db = opts.database;

  return new Elysia({ name: "admin-user-worktree-grants", },)
    .post(
      `${prefix}/admin/user-worktree-grants`,
      async (ctx,) => {
        const auth = ctx as unknown as Ctx;
        const adminId = requireUserId(auth,);
        if (typeof adminId !== "string") { return adminId; }
        if (!can(auth.userRole ?? null, "admin.system",)) { return forbiddenResponse(); }

        const { userId, worktreeRef, expiresAt, } = auth.body as {
          userId: string;
          worktreeRef: string;
          expiresAt?: string;
        };

        const result = await grantUserWorktree(db, {
          userId,
          worktreeRef,
          grantedBy: adminId,
          ...(expiresAt === undefined ? {} : { expiresAt, }),
        },);

        if (!result.ok) { return grantErrorResponse(result,); }
        return jsonResponse({ data: { grant: result.grant, }, },);
      },
      {
        body: GrantBody,
        response: { 200: GrantEnvelope, },
        detail: {
          summary: "Grant a user one harness worktree",
          description:
            "Creates the single active bare-ref worktree assignment for a user. The issuer is the authenticated admin; a caller-supplied principal field is never read. Existing active grants conflict until explicitly revoked.",
          tags: ["Admin", "Harness",],
        },
      },
    )
    .delete(
      `${prefix}/admin/user-worktree-grants/:userId/:worktreeRef`,
      async (ctx,) => {
        const auth = ctx as unknown as Ctx;
        const adminId = requireUserId(auth,);
        if (typeof adminId !== "string") { return adminId; }
        if (!can(auth.userRole ?? null, "admin.system",)) { return forbiddenResponse(); }

        const { userId, worktreeRef, } = auth.params as { userId: string; worktreeRef: string };
        const result = await revokeUserWorktree(db, {
          userId,
          worktreeRef,
          revokedBy: adminId,
        },);

        if (!result.ok) { return grantErrorResponse(result,); }
        return jsonResponse({ data: { grant: result.grant, }, },);
      },
      {
        params: GrantParams,
        response: { 200: GrantEnvelope, },
        detail: {
          summary: "Revoke a user's active worktree grant",
          description:
            "Stamps revoked_at/revoked_by on the active row; the row stays as audit history. The revoker is the authenticated admin, never a request field.",
          tags: ["Admin", "Harness",],
        },
      },
    )
    .get(
      `${prefix}/admin/user-worktree-grants/:userId`,
      async (ctx,) => {
        const auth = ctx as unknown as Ctx;
        const adminId = requireUserId(auth,);
        if (typeof adminId !== "string") { return adminId; }
        if (!can(auth.userRole ?? null, "admin.system",)) { return forbiddenResponse(); }

        const { userId, } = auth.params as { userId: string };
        const result = await listUserWorktreeGrants(db, userId,);
        return jsonResponse({ data: { grants: result.grants, }, },);
      },
      {
        params: UserParams,
        response: { 200: GrantListEnvelope, },
        detail: {
          summary: "List a user's worktree grants",
          description: "Read-only audit list of all grant rows for one user, including revoked and expired rows.",
          tags: ["Admin", "Harness",],
        },
      },
    );
}
