// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin CRUD for integration tokens (ADR-credentials-issuer-model §Decision
 * a — admin-scoped, server-provided capability for integration clients).
 *
 *   POST   /admin/integration-tokens        mint — raw token returned ONCE
 *   GET    /admin/integration-tokens        list — NO secret material
 *   DELETE /admin/integration-tokens/:id    revoke (row-value revoked_at)
 *
 * Guard: the standard admin triple (`requireUserId` + `can("admin.system")`)
 * — same shape as carriage/metrics. Cross-admin by design: ANY admin-class
 * caller may list and revoke (these are server-provided capabilities, not
 * personal property); the minter is recorded as `issuer_admin_user_id`.
 * Integration-token principals can NEVER reach this surface — the auth chain
 * confines `external-agent` to `integrations/` paths, so tokens cannot mint
 * or revoke tokens (privilege-escalation proof pinned in tests).
 *
 * Audit-log and revoke bodies live in ./token-shared.ts (shared with
 * agent-tokens); only the table/audit-kind config differs here.
 */
import { Elysia, t, } from "elysia";
import type { IntegrationTokenScope, } from "../../db/enums";
import { mintIntegrationToken, } from "../../middleware/auth/integration-token";
import { can, } from "../../users/permissions";
import { toDate, } from "../../utils/date";
import { ErrorResponse, SuccessResponse, } from "../../validation/schemas";
import { forbiddenResponse, jsonResponse, requireUserId, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { auditTokenAction, integrationTokenAuditKind, revokeTokenRow, } from "./token-shared";
import type { AdminRouteOpts, } from "./types";

/** TypeBox body for minting — expiry OPTIONAL; omitted -> 24h default,
 * requested instants clamped to 7d by the mint helper. The tier union is the
 * FacadeScope vocabulary (IntegrationTokenScope values). */
const MintBody = t.Object({
  name: t.String({ minLength: 1, maxLength: 120, },),
  scopes: t.Union([t.Literal("read",), t.Literal("chat-write",),],),
  expiresAt: t.Optional(t.String({ minLength: 1, },),),
},);

/** Admin-facing projection — secret material (hash + raw) never leaves. */
interface TokenView {
  id: string;
  name: string;
  scopes: IntegrationTokenScope;
  issuerAdminUserId: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  expiresAt: string | null;
}

function toView(row: {
  id: string;
  name: string;
  scopes: string;
  issuer_admin_user_id: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  expires_at: string | null;
},): TokenView {
  return {
    id: row.id,
    name: row.name,
    scopes: row.scopes as IntegrationTokenScope,
    issuerAdminUserId: row.issuer_admin_user_id,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    expiresAt: row.expires_at,
  };
}

/**
 * Integration-token admin CRUD plugin (mounts under the admin barrel).
 * @param opts - database/config threaded like every admin plugin
 * @param prefix - mount prefix (production: `/api/v1`)
 * @returns the Elysia plugin
 */
export function integrationTokenRoutes(opts: AdminRouteOpts, prefix = "/api",) {
  const db = opts.database;

  return new Elysia({ name: "admin-integration-tokens", },)
    .post(
      `${prefix}/admin/integration-tokens`,
      async (ctx,) => {
        const adminId = requireUserId(ctx,);
        if (typeof adminId !== "string") { return adminId; }
        if (!can(requestAuth(ctx,).userRole ?? null, "admin.system",)) { return forbiddenResponse(); }

        const body = ctx.body as { name: string; scopes: "read" | "chat-write"; expiresAt?: string };
        // An unparseable instant cannot be clamped — keep the existing 400 at
        // the trust boundary before mintIntegrationToken stamps the expiry.
        let requestedExpiresAt: string | undefined;
        if (body.expiresAt !== undefined) {
          const parsed = toDate(body.expiresAt,);
          if (Number.isNaN(parsed.getTime(),)) {
            return jsonResponse({
              error: "invalid_expires_at",
              message: "expiresAt must be an ISO 8601 instant",
            }, 400,);
          }

          requestedExpiresAt = parsed.toISOString();
        }

        const { raw, hash, expiresAt, } = mintIntegrationToken(requestedExpiresAt,);
        const id = crypto.randomUUID();
        await db.insertInto("integration_tokens",).values({
          id,
          name: body.name,
          token_hash: hash,
          scopes: body.scopes,
          issuer_admin_user_id: adminId,
          expires_at: expiresAt,
        },).execute();

        await auditTokenAction(db, integrationTokenAuditKind, "mint", adminId, id,);

        // The ONE response carrying the raw token — shown exactly once.
        return jsonResponse({
          data: { id, name: body.name, scopes: body.scopes, expiresAt, token: raw, },
        },);
      },
      {
        body: MintBody,
        response: {
          200: SuccessResponse,
          400: ErrorResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          422: ErrorResponse,
        },
      },
    )
    .get(
      `${prefix}/admin/integration-tokens`,
      async (ctx,) => {
        const adminId = requireUserId(ctx,);
        if (typeof adminId !== "string") { return adminId; }
        if (!can(requestAuth(ctx,).userRole ?? null, "admin.system",)) { return forbiddenResponse(); }

        // List is cross-admin and SECRET-FREE: no token_hash, no raw token.
        const rows = await db
          .selectFrom("integration_tokens",)
          .select([
            "id",
            "name",
            "scopes",
            "issuer_admin_user_id",
            "created_at",
            "last_used_at",
            "revoked_at",
            "expires_at",
          ],)
          .orderBy("created_at", "desc",)
          .execute();

        return jsonResponse({ data: rows.map((row,) => toView(row,)), },);
      },
      {
        response: {
          200: SuccessResponse,
          401: ErrorResponse,
          403: ErrorResponse,
        },
      },
    )
    .delete(
      `${prefix}/admin/integration-tokens/:id`,
      async (ctx,) => {
        const adminId = requireUserId(ctx,);
        if (typeof adminId !== "string") { return adminId; }
        if (!can(requestAuth(ctx,).userRole ?? null, "admin.system",)) { return forbiddenResponse(); }

        return revokeTokenRow(db, "integration_tokens", integrationTokenAuditKind, adminId, ctx.params.id,);
      },
      {
        params: t.Object({ id: t.String({ minLength: 1, },), },),
        response: {
          200: SuccessResponse,
          401: ErrorResponse,
          403: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
      },
    );
}
