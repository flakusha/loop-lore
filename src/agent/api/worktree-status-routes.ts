// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Read-only agent surface for worktree/finalize/ledger status + preflight:
 *   GET /api/v1/agent/worktrees/status
 *   GET /api/v1/agent/worktrees/preflight
 * Both are gated by `agent:worktree` and never mutate git/giwt state.
 */
import { Elysia, t, } from "elysia";
import { resolve, } from "node:path";
import { AgentTokenScope, } from "../../db/enums";
import {
  badRequestResponse,
  internalErrorResponse,
  jsonResponse,
  notFoundResponse,
} from "../../routes/http-utils";
import { ErrorResponse, } from "../../validation/schemas";
import { requireAgentScope, } from "./auth";
import type { AgentRouteOpts, } from "./types";
import { collectWorktreeStatus, WorktreeStatusError, type WorktreeStatusOptions, } from "./worktree-status";
import { REF_RE, } from "./worktree-status-git";
import { isPreflightAction, preflightSpawn, preflightWorktree, } from "./worktree-status-preflight";
import type { PreflightResult, } from "./worktree-status-types";

/** Route options plus an optional seam bag for status/preflight tests. */
export interface WorktreeStatusRouteOpts extends AgentRouteOpts {
  worktreeStatus?: Partial<WorktreeStatusOptions>;
}

const QUERY = t.Object({
  worktree: t.Optional(t.String({ maxLength: 512, },),),
  branch: t.Optional(t.String({ maxLength: 256, },),),
  base: t.Optional(t.String({ maxLength: 256, },),),
  action: t.Optional(t.String({ maxLength: 32, },),),
},);

const SHARED_RESPONSE = {
  200: t.Object({ data: t.Any(), },),
  400: ErrorResponse,
  401: ErrorResponse,
  403: ErrorResponse,
  404: ErrorResponse,
  429: ErrorResponse,
  500: ErrorResponse,
};

function statusErrorResponse(error: unknown,): Response {
  if (error instanceof WorktreeStatusError) {
    return error.status === 404 ? notFoundResponse(error.message,) : badRequestResponse(error.message,);
  }

  return internalErrorResponse("could not read worktree status",);
}

function validRef(value: string,): boolean {
  return value.length > 0 && value.length <= 256 && REF_RE.test(value,) && !value.includes("..",);
}

async function countActiveAgentWorktrees(database: AgentRouteOpts["database"],): Promise<number> {
  try {
    const row = await database.selectFrom("rsi_agent_worktrees",)
      .select((eb,) => eb.fn.countAll<number>().as("count",))
      .where("removed_at", "is", null,)
      .executeTakeFirst();

    return Number(row?.count ?? 0,);
  } catch {
    return 0;
  }
}

/**
 * Build the read-only worktree status/preflight plugin.
 * @param opts - database, limiters, repo root + injectable status seams
 * @param prefix - mount prefix (`/api/v1` in production)
 */
export function worktreeStatusRoutes(opts: WorktreeStatusRouteOpts, prefix = "/api",): Elysia {
  const guard = requireAgentScope(AgentTokenScope.Worktree, opts,);
  const baseRoot = resolve(opts.repoRoot ?? process.cwd(),);
  const optionsFor = (
    input: { worktree?: string; base?: string; activeAgentWorktrees: number },
  ): WorktreeStatusOptions => ({
    ...opts.worktreeStatus,
    repoRoot: opts.worktreeStatus?.repoRoot ?? baseRoot,
    now: opts.worktreeStatus?.now ?? opts.now,
    ...(input.worktree === undefined ? {} : { worktree: input.worktree, }),
    ...(input.base === undefined ? {} : { base: input.base, }),
    activeAgentWorktrees: opts.worktreeStatus?.activeAgentWorktrees ?? input.activeAgentWorktrees,
  });

  return new Elysia({ name: "agent-worktree-status", },)
    .guard({ beforeHandle: guard, }, (app,) =>
      app
        .get(
          `${prefix}/agent/worktrees/status`,
          async (ctx,): Promise<Response> => {
            const q = ctx.query;
            const worktree = q.worktree === undefined || q.worktree === "" ? undefined : q.worktree;
            try {
              const active = await countActiveAgentWorktrees(opts.database,);
              const report = await collectWorktreeStatus(
                optionsFor({ worktree, base: q.base, activeAgentWorktrees: active, },),
              );

              return jsonResponse({ data: report, },);
            } catch (error) {
              return statusErrorResponse(error,);
            }
          },
          {
            query: QUERY,
            response: SHARED_RESPONSE,
            detail: {
              summary: "Read-only worktree/finalize/ledger status",
              description:
                "Lists enrolled worktrees with clean/dirty counts, ahead/behind vs base, rebase state, active finalize/check locks, slot occupancy, ledger recency, last check report pointer/status, and a typed readiness state (ready | dirty | behind | rebase-in-progress | active-finalize | slot-busy | gpg-cold | unknown). Optional ?worktree=<name|branch|path> filters to one confined worktree; unknown or foreign identifiers return 404 and malformed/traversal ones return 400.",
              tags: ["Agent API", "Worktree",],
            },
          },
        )
        .get(
          `${prefix}/agent/worktrees/preflight`,
          async (ctx,): Promise<Response> => {
            const q = ctx.query;
            if (q.action !== undefined && q.action !== "" && !isPreflightAction(q.action,)) {
              return badRequestResponse("invalid action; expected finalize, commit, check, or spawn",);
            }

            if (q.branch !== undefined && q.branch !== "" && !validRef(q.branch,)) {
              return badRequestResponse("invalid branch ref",);
            }

            if (q.base !== undefined && q.base !== "" && !validRef(q.base,)) {
              return badRequestResponse("invalid base ref",);
            }

            const worktree = q.worktree === undefined || q.worktree === "" ? undefined : q.worktree;
            const branch = q.branch === undefined || q.branch === "" ? undefined : q.branch;
            const base = q.base === undefined || q.base === "" ? undefined : q.base;
            const action = q.action === undefined || q.action === ""
              ? (worktree === undefined ? "spawn" : "finalize")
              : q.action;

            if (worktree !== undefined && action === "spawn") {
              return badRequestResponse("spawn preflight does not take a worktree target; use branch",);
            }

            if (worktree === undefined && action !== "spawn") {
              return badRequestResponse(`worktree is required for ${action} preflight`,);
            }

            try {
              const active = await countActiveAgentWorktrees(opts.database,);
              const report = await collectWorktreeStatus(
                optionsFor({ worktree, base, activeAgentWorktrees: active, },),
              );

              let result: PreflightResult;
              if (worktree !== undefined) {
                result = preflightWorktree(report, report.worktrees[0]!, action,);
              } else {
                result = preflightSpawn(report, { branch: branch ?? null, base, },);
              }

              return jsonResponse({ data: result, },);
            } catch (error) {
              return statusErrorResponse(error,);
            }
          },
          {
            query: QUERY,
            response: SHARED_RESPONSE,
            detail: {
              summary: "Preflight worktree finalize/commit/check or spawn",
              description:
                "Typed read-only readiness check. With ?worktree=<id>&action=finalize|commit|check evaluates that worktree (finalize default); with ?branch=<new-branch>&action=spawn evaluates repo-wide collision/readiness for a new worktree. Refusals return 200 with ok:false and a blockers list naming the state (dirty, behind, rebase-in-progress, active-finalize, slot-busy, gpg-cold, branch-in-use, unknown) plus a next-action hint.",
              tags: ["Agent API", "Worktree",],
            },
          },
        ),);
}
