// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Scoped project summary read routes (P1, A§1.6 read side):
 * `GET /api/v1/projects` and `GET /api/v1/projects/:projectId/worktrees`.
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
        .get(`${prefix}/projects`, async () => {
          const ownerLaneFor = ledgerOwnerLaneFor(repoRoot,);
          let live: ProjectSummary | null = null;
          try {
            live = await syncProject(database, repoRoot, ownerLaneFor,);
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
        .get(`${prefix}/projects/:projectId/worktrees`, async (ctx,) => {
          const { projectId, } = ctx.params as { projectId: string };
          const summary = await syncProjectById(database, projectId, ledgerOwnerLaneFor(repoRoot,),);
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
        },),);
}
