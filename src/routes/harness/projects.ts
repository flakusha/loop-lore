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
 *
 * Registration facade: the route handlers live in `projects-registry.ts`
 * (summary reads) and `projects-enrol.ts` (enrolment lifecycle), with the
 * shared guard/scope helpers in `projects-shared.ts`. The `.use()` order
 * below preserves the original route registration order exactly.
 */
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { getSelfAnnounceIdentity, type SelfAnnounceIdentity, } from "../../projects/self-announce";
import { projectEnrolRoutes, } from "./projects-enrol";
import { projectSummaryRoutes, } from "./projects-registry";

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
  return new Elysia({ name: "harness-projects", },)
    .use(projectSummaryRoutes({ database, repoRoot, resolveSelfAnnounceIdentity, }, prefix,),)
    .use(projectEnrolRoutes({ database, }, prefix,),);
}
