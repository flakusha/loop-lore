// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Project summary read routes (list, detail, worktrees, single worktree) —
 * pure move out of `projects.ts`; see that facade for registration order.
 */
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { getChildLogger, } from "../../logger";
import {
  filterSummaryToScope,
  ledgerOwnerLaneFor,
  listCachedProjects,
  projectInScope,
  type ProjectSummary,
  syncProject,
  syncProjectById,
} from "../../projects/project-service";
import {
  announceInstanceProject,
  announceInstanceProjectIfAbsent,
  selfAnnounceEnabled,
  type SelfAnnounceIdentity,
} from "../../projects/self-announce";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, } from "../http-utils";
import { probeForced, projectGuard, scopeFor, summaryBody, } from "./projects-shared";

export function projectSummaryRoutes(
  {
    database,
    repoRoot,
    resolveSelfAnnounceIdentity,
  }: {
    database: Kysely<DB>;
    repoRoot: string;
    resolveSelfAnnounceIdentity: () => SelfAnnounceIdentity | undefined;
  },
  prefix: string,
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

  return new Elysia({ name: "harness-projects-registry", },)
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
          response: { 200: summaryBody, 401: ErrorResponse, 403: ErrorResponse, },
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
          response: { 200: summaryBody, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, },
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
          response: { 200: summaryBody, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, },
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
          response: { 200: summaryBody, 401: ErrorResponse, 403: ErrorResponse, 404: ErrorResponse, },
        },),);
}
