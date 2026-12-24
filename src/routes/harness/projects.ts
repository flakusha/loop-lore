// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Scoped project summary read routes (P1, A§1.6 read side):
 * `GET /api/v1/projects`, `GET /api/v1/projects/:projectId`,
 * `GET /api/v1/projects/:projectId/worktrees` and
 * `GET /api/v1/projects/:projectId/worktrees/:ref`.
 * `?probe=1` on the list/detail reads bypasses the 5 s in-memory probe
 * cache and forces a live probe; any other value keeps default tiers.
 * The bare detail returns the project summary without embedded
 * worktree detail; the single-worktree read returns one worktree
 * summary object verbatim from the project summary shape.
 *
 * Mounted OUTSIDE the harness plugin's blanket guard (like the profile
 * routes) but self-guarded on every endpoint: admins and internal-service
 * see all projects; users see projects containing their granted worktree
 * (`user_worktree_grants`); external agents see only their own agent
 * worktrees (`rsi_agent_worktrees` by credential). Scoped-out projects
 * read as 404, indistinguishable from missing.
 * Summaries are tier-labelled: the locally-probed project is LIVE, the
 * rest are CACHE rows with their stored probe stamps.
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { sql, } from "kysely";
import { basename, } from "node:path";
import type { DB, } from "../../db/schema";
import { type PermissionCtx, requirePermission, } from "../../middleware/permissions";
import { toPrincipalKind, } from "../../middleware/principal-kind";
import {
  filterSummaryToScope,
  ledgerOwnerLaneFor,
  listCachedProjects,
  projectInScope,
  type ProjectScope,
  type ProjectSummary,
  syncProject,
  syncProjectById,
} from "../../projects/project-service";
import { can, } from "../../users/permissions";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, } from "../http-utils";

/** Wire shape of one summary (service type serialized verbatim). */
const summaryBody = t.Any();

/** True only for an explicit `?probe=1` (forces a live probe). */
function probeForced(ctx: unknown,): boolean {
  return (ctx as { query?: { probe?: unknown } }).query?.probe === "1";
}

const adminOnly = requirePermission("admin.system",);

/** Ctx fields the guard/scope resolution reads (derive population varies by mount). */
interface ScopedCtx extends PermissionCtx {
  principalKind?: unknown;
  credentialId?: string | null;
}

/**
 * D-3 guard: admin (`admin.system`) proceeds; any other caller carrying a
 * resolved principal kind (narrowed fail-closed via `toPrincipalKind`)
 * proceeds to the scoped handlers; no kind falls through to 403.
 */
async function projectGuard(ctx: ScopedCtx,): Promise<Response | undefined> {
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
function scopeFor(database: Kysely<DB>, ctx: unknown,): Promise<ProjectScope | undefined> {
  return resolveProjectScope(database, ctx as ScopedCtx,);
}

/**
 * Build the project routes sub-plugin.
 * @param opts - injected database handle and probe root (server cwd default)
 * @param opts.database - registry cache handle
 * @param opts.repoRoot - any worktree path of the local project
 * @param prefix - mount prefix, matching the parent plugin
 * @returns The Elysia plugin, ready for `.use()`.
 */
export function projectRoutes(
  { database, repoRoot = process.cwd(), }: { database: Kysely<DB>; repoRoot?: string },
  prefix: string = "/api/v1",
) {
  return new Elysia({ name: "harness-projects", },)
    .guard({ beforeHandle: projectGuard, }, (app,) =>
      app
        .get(`${prefix}/projects`, async (ctx,) => {
          const scope = await scopeFor(database, ctx,);
          const ownerLaneFor = ledgerOwnerLaneFor(repoRoot,);
          let live: ProjectSummary | null = null;
          try {
            live = filterSummaryToScope(
              await syncProject(database, repoRoot, ownerLaneFor, { forceProbe: probeForced(ctx,), },),
              scope,
            );
          } catch {
            // Not inside a git checkout: fall through to the cache tier.
          }

          const cached = await listCachedProjects(database, scope,);
          const projects = (live === null
            ? cached
            : [
              live,
              ...cached.filter((p,) =>
                p.id !== live!.id && (live!.commonDir === null || p.commonDir !== live!.commonDir)
              ),
            ])
            .filter((p,) => projectInScope(scope, p.worktrees,));

          return jsonResponse({ projects, },);
        }, {
          response: { 200: summaryBody, 403: ErrorResponse, },
        },)
        .get(`${prefix}/projects/:projectId`, async (ctx,) => {
          const scope = await scopeFor(database, ctx,);
          const { projectId, } = ctx.params as { projectId: string };
          const summary = await syncProjectById(database, projectId, ledgerOwnerLaneFor(repoRoot,), {
            forceProbe: probeForced(ctx,),
          }, scope,);

          if (summary === null) {
            return jsonError({
              message: `Project "${projectId}" not found`,
              status: HttpStatus.NotFound,
              code: ErrorCode.NotFound,
            },);
          }

          // Bare detail: project summary without embedded worktree detail.
          return jsonResponse({
            id: summary.id,
            identityKey: summary.identityKey,
            displayName: summary.displayName,
            root: summary.root,
            commonDir: summary.commonDir,
            freshness: summary.freshness,
            probedAt: summary.probedAt,
            rollup: summary.rollup,
            remotes: summary.remotes,
          },);
        }, {
          response: { 200: summaryBody, 403: ErrorResponse, 404: ErrorResponse, },
        },)
        .get(`${prefix}/projects/:projectId/worktrees`, async (ctx,) => {
          const scope = await scopeFor(database, ctx,);
          const { projectId, } = ctx.params as { projectId: string };
          const summary = await syncProjectById(database, projectId, ledgerOwnerLaneFor(repoRoot,), {
            forceProbe: probeForced(ctx,),
          }, scope,);

          if (summary === null) {
            return jsonError({
              message: `Project "${projectId}" not found`,
              status: HttpStatus.NotFound,
              code: ErrorCode.NotFound,
            },);
          }

          return jsonResponse(summary,);
        }, {
          response: { 200: summaryBody, 403: ErrorResponse, 404: ErrorResponse, },
        },)
        .get(`${prefix}/projects/:projectId/worktrees/:ref`, async (ctx,) => {
          const scope = await scopeFor(database, ctx,);
          const { projectId, ref, } = ctx.params as { projectId: string; ref: string };
          const summary = await syncProjectById(database, projectId, ledgerOwnerLaneFor(repoRoot,), {
            forceProbe: probeForced(ctx,),
          }, scope,);

          if (summary === null) {
            return jsonError({
              message: `Project "${projectId}" not found`,
              status: HttpStatus.NotFound,
              code: ErrorCode.NotFound,
            },);
          }

          const worktree = summary.worktrees.find((w,) => w.ref === ref);
          if (worktree === undefined) {
            return jsonError({
              message: `Worktree "${ref}" not found in project "${projectId}"`,
              status: HttpStatus.NotFound,
              code: ErrorCode.NotFound,
            },);
          }

          return jsonResponse(worktree,);
        }, {
          response: { 200: summaryBody, 403: ErrorResponse, 404: ErrorResponse, },
        },),);
}
