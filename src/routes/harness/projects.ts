// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 440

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
 *
 * D-5 enrolment (same guard): `POST .../enrol` (announce/upsert),
 * `POST .../heartbeat`, `DELETE .../enrol?instanceId=` and
 * `GET .../instances` (read-time stale flag). Writes additionally
 * require a write-capable kind (admin/internal-service/external-agent);
 * granted users are read-only here (403). Project scope is re-checked
 * per request: out-of-scope and unknown projects both read 404. Rows are
 * bound to the enroling credential: a different external-agent credential
 * re-enrolling reads 409, and heartbeat/revoke read 404 (never leaked);
 * admin/internal-service bypass and rebind (to NULL, their credential id).
 * NULL-credential rows follow the project-scope rule only.
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { sql, } from "kysely";
import { basename, } from "node:path";
import type { DB, } from "../../db/schema";
import { getChildLogger, } from "../../logger";
import { type PermissionCtx, requirePermission, } from "../../middleware/permissions";
import { toPrincipalKind, } from "../../middleware/principal-kind";
import {
  enrolInstanceProject,
  filterSummaryToScope,
  instanceCapsError,
  instanceIdError,
  type InstanceProjectCaller,
  InstanceProjectCredentialConflictError,
  ledgerOwnerLaneFor,
  listCachedProjects,
  listInstanceProjects,
  projectInScope,
  type ProjectScope,
  type ProjectSummary,
  revokeInstanceProject,
  syncProject,
  syncProjectById,
  touchInstanceProjectHeartbeat,
} from "../../projects/project-service";
import {
  announceInstanceProject,
  announceInstanceProjectIfAbsent,
  getSelfAnnounceIdentity,
  selfAnnounceEnabled,
  type SelfAnnounceIdentity,
} from "../../projects/self-announce";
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

/** 404 body, indistinguishable for missing vs out-of-scope projects. */
function projectNotFound(projectId: string,): ReturnType<typeof jsonError> {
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
async function projectVisible(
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
function writeKindError(ctx: ScopedCtx,): Response | undefined {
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
function callerFor(ctx: ScopedCtx,): InstanceProjectCaller {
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
function bodyRecord(ctx: unknown,): Record<string, unknown> {
  const body = (ctx as { body?: unknown }).body;
  return typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
}

/** 422 for a bounded-input validation failure (D-5 instanceId/caps). */
function validationError(message: string,): ReturnType<typeof jsonError> {
  return jsonError({
    message,
    status: HttpStatus.UnprocessableEntity,
    code: ErrorCode.ValidationError,
  },);
}

/** 404 for a heartbeat/revoke naming no enrolment row. */
function instanceNotFound(projectId: string, instanceId: string,): ReturnType<typeof jsonError> {
  return jsonError({
    message: `Instance "${instanceId}" is not enrolled in project "${projectId}"`,
    status: HttpStatus.NotFound,
    code: ErrorCode.NotFound,
  },);
}

/**
 * Build the project routes sub-plugin.
 * @param opts - injected database handle and probe root (server cwd default)
 * @param opts.database - registry cache handle
 * @param opts.repoRoot - any worktree path of the local project
 * @param opts.resolveSelfAnnounceIdentity - announce-on-register identity resolver (per request; defaults to the boot identity)
 * @param prefix - mount prefix, matching the parent plugin
 * @returns The Elysia plugin, ready for `.use()`.
 */
export function projectRoutes(
  {
    database,
    repoRoot = process.cwd(),
    resolveSelfAnnounceIdentity = getSelfAnnounceIdentity,
  }: {
    database: Kysely<DB>;
    repoRoot?: string;
    resolveSelfAnnounceIdentity?: () => SelfAnnounceIdentity | undefined;
  },
  prefix: string = "/api/v1",
) {
  // Canonical-id announce (rekey edge): syncProjectById may create the
  // canonical project row (upsertCache deletes stale-id rows), which the
  // list-route snapshot cannot see on a later list call — by then the
  // canonical id is already known, so no enrolment would ever land.
  // Enrolment-absence plus the preserving path make this safe on every
  // detail/worktrees read: existing rows are never rewritten here.
  const announceCanonicalIfAbsent = async (projectId: string,): Promise<void> => {
    try {
      if (!selfAnnounceEnabled()) { return; }
      const identity = resolveSelfAnnounceIdentity();
      if (identity === undefined) { return; }
      await announceInstanceProjectIfAbsent(database, {
        instanceId: identity.instanceId,
        caps: identity.caps,
        projectId,
      },);
    } catch (error) {
      getChildLogger("routes/harness/projects",)?.warn(
        "announce-on-register (canonical) failed; continuing read",
        { error: String(error,), projectId, },
      );
    }
  };

  return new Elysia({ name: "harness-projects", },)
    .guard({ beforeHandle: projectGuard, }, (app,) =>
      app
        .get(`${prefix}/projects`, async (ctx,) => {
          const scope = await scopeFor(database, ctx,);
          const ownerLaneFor = ledgerOwnerLaneFor(repoRoot,);
          // Announce-on-register snapshot: project ids registered before this
          // sync. Fail-soft: any failure here skips announcing, never the read.
          let knownProjectIds: ReadonlySet<string> | null = null;
          let announceIdentity: SelfAnnounceIdentity | undefined;
          try {
            if (selfAnnounceEnabled()) {
              announceIdentity = resolveSelfAnnounceIdentity();
              if (announceIdentity !== undefined) {
                const rows = await database.selectFrom("projects",).select("id",).execute();
                knownProjectIds = new Set(rows.map((r,) => r.id),);
              }
            }
          } catch (error) {
            getChildLogger("routes/harness/projects",)?.warn(
              "announce-on-register snapshot failed; skipping announce",
              {
                error: String(error,),
              },
            );

            knownProjectIds = null;
            announceIdentity = undefined;
          }

          let live: ProjectSummary | null = null;
          try {
            live = filterSummaryToScope(
              await syncProject(database, repoRoot, ownerLaneFor, { forceProbe: probeForced(ctx,), },),
              scope,
            );
          } catch {
            // Not inside a git checkout: fall through to the cache tier.
          }

          // Announce only a project this sync NEWLY created. Existing-project
          // syncs write no enrolment: that gate avoids heartbeat churn on
          // every sync. The helper is credential-preserving (never rebinds
          // a row a concurrent credential enrolment bound mid-probe) and
          // fail-soft (logs, never throws), so this cannot fail the read.
          if (
            live !== null && knownProjectIds !== null && announceIdentity !== undefined &&
            !knownProjectIds.has(live.id,)
          ) {
            await announceInstanceProject(database, {
              instanceId: announceIdentity.instanceId,
              caps: announceIdentity.caps,
              projectId: live.id,
            },);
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

          await announceCanonicalIfAbsent(summary.id,);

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

          await announceCanonicalIfAbsent(summary.id,);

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

          await announceCanonicalIfAbsent(summary.id,);

          return jsonResponse(worktree,);
        }, {
          response: { 200: summaryBody, 403: ErrorResponse, 404: ErrorResponse, },
        },)
        .post(`${prefix}/projects/:projectId/enrol`, async (ctx,) => {
          const denied = writeKindError(ctx as ScopedCtx,);
          if (denied !== undefined) { return denied; }
          const { projectId, } = ctx.params as { projectId: string };
          const scope = await scopeFor(database, ctx,);
          if (!(await projectVisible(database, projectId, scope,))) { return projectNotFound(projectId,); }

          const body = bodyRecord(ctx,);
          const idMessage = instanceIdError(body.instanceId,);
          if (idMessage !== null) { return validationError(idMessage,); }
          const capsMessage = instanceCapsError(body.caps,);
          if (capsMessage !== null) { return validationError(capsMessage,); }

          try {
            const enrolled = await enrolInstanceProject(database, {
              instanceId: body.instanceId as string,
              projectId,
              caps: body.caps as string[] | undefined,
              caller: callerFor(ctx as ScopedCtx,),
            },);

            return jsonResponse(enrolled,);
          } catch (error) {
            if (error instanceof InstanceProjectCredentialConflictError) {
              return jsonError({
                message: error.message,
                status: HttpStatus.Conflict,
                code: ErrorCode.Conflict,
              },);
            }

            throw error;
          }
        }, {
          response: {
            200: summaryBody,
            403: ErrorResponse,
            404: ErrorResponse,
            409: ErrorResponse,
            422: ErrorResponse,
          },
        },)
        .post(`${prefix}/projects/:projectId/heartbeat`, async (ctx,) => {
          const denied = writeKindError(ctx as ScopedCtx,);
          if (denied !== undefined) { return denied; }
          const { projectId, } = ctx.params as { projectId: string };
          const scope = await scopeFor(database, ctx,);
          if (!(await projectVisible(database, projectId, scope,))) { return projectNotFound(projectId,); }

          const body = bodyRecord(ctx,);
          const idMessage = instanceIdError(body.instanceId,);
          if (idMessage !== null) { return validationError(idMessage,); }

          const touched = await touchInstanceProjectHeartbeat(database, {
            instanceId: body.instanceId as string,
            projectId,
            caller: callerFor(ctx as ScopedCtx,),
          },);

          if (touched === null) { return instanceNotFound(projectId, body.instanceId as string,); }

          return jsonResponse({
            instanceId: touched.instanceId,
            projectId: touched.projectId,
            lastHeartbeatAt: touched.lastHeartbeatAt,
          },);
        }, {
          response: {
            200: summaryBody,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },)
        .delete(`${prefix}/projects/:projectId/enrol`, async (ctx,) => {
          const denied = writeKindError(ctx as ScopedCtx,);
          if (denied !== undefined) { return denied; }
          const { projectId, } = ctx.params as { projectId: string };
          const scope = await scopeFor(database, ctx,);
          if (!(await projectVisible(database, projectId, scope,))) { return projectNotFound(projectId,); }

          const instanceId = (ctx.query as { instanceId?: unknown }).instanceId;
          const idMessage = instanceIdError(instanceId,);
          if (idMessage !== null) { return validationError(idMessage,); }

          const revoked = await revokeInstanceProject(database, {
            instanceId: instanceId as string,
            projectId,
            caller: callerFor(ctx as ScopedCtx,),
          },);

          if (!revoked) { return instanceNotFound(projectId, instanceId as string,); }

          return jsonResponse({ instanceId: instanceId as string, projectId, revoked: true, },);
        }, {
          response: {
            200: summaryBody,
            403: ErrorResponse,
            404: ErrorResponse,
            422: ErrorResponse,
          },
        },)
        .get(`${prefix}/projects/:projectId/instances`, async (ctx,) => {
          const { projectId, } = ctx.params as { projectId: string };
          const scope = await scopeFor(database, ctx,);
          if (!(await projectVisible(database, projectId, scope,))) { return projectNotFound(projectId,); }

          return jsonResponse({ instances: await listInstanceProjects(database, projectId,), },);
        }, {
          response: { 200: summaryBody, 403: ErrorResponse, 404: ErrorResponse, },
        },),);
}
