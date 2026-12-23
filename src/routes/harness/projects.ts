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
 * routes) but self-guarded with `admin.system` on every endpoint — the
 * blanket guard does not cover sub-plugins, so nothing here relies on it.
 * Summaries are tier-labelled: the locally-probed project is LIVE, the
 * rest are CACHE rows with their stored probe stamps.
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { requirePermission, } from "../../middleware/permissions";
import {
  ledgerOwnerLaneFor,
  listCachedProjects,
  type ProjectSummary,
  syncProject,
  syncProjectById,
} from "../../projects/project-service";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, } from "../http-utils";

/** Wire shape of one summary (service type serialized verbatim). */
const summaryBody = t.Any();

/** True only for an explicit `?probe=1` (forces a live probe). */
function probeForced(ctx: unknown,): boolean {
  return (ctx as { query?: { probe?: unknown } }).query?.probe === "1";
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
    .guard({ beforeHandle: requirePermission("admin.system",), }, (app,) =>
      app
        .get(`${prefix}/projects`, async (ctx,) => {
          const ownerLaneFor = ledgerOwnerLaneFor(repoRoot,);
          let live: ProjectSummary | null = null;
          try {
            live = await syncProject(database, repoRoot, ownerLaneFor, { forceProbe: probeForced(ctx,), },);
          } catch {
            // Not inside a git checkout: fall through to the cache tier.
          }

          const cached = await listCachedProjects(database,);
          const projects = live === null
            ? cached
            : [live, ...cached.filter((p,) => p.id !== live!.id && p.commonDir !== live!.commonDir),];

          return jsonResponse({ projects, },);
        }, {
          response: { 200: summaryBody, 403: ErrorResponse, },
        },)
        .get(`${prefix}/projects/:projectId`, async (ctx,) => {
          const { projectId, } = ctx.params as { projectId: string };
          const summary = await syncProjectById(database, projectId, ledgerOwnerLaneFor(repoRoot,), {
            forceProbe: probeForced(ctx,),
          },);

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
          const { projectId, } = ctx.params as { projectId: string };
          const summary = await syncProjectById(database, projectId, ledgerOwnerLaneFor(repoRoot,), {
            forceProbe: probeForced(ctx,),
          },);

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
          const { projectId, ref, } = ctx.params as { projectId: string; ref: string };
          const summary = await syncProjectById(database, projectId, ledgerOwnerLaneFor(repoRoot,), {
            forceProbe: probeForced(ctx,),
          },);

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
