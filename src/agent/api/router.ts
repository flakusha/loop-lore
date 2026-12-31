// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RSI agent API router (TASK-recursive-self-improvement-agent-api-router-
 * and-token-scope-).
 *
 * Mounts the `/api/v1/agent/*` surface. `GET /agent/whoami` is the identity
 * probe; the two implemented capability sub-routes hang off the same plugin
 * and share the `requireAgentScope(...)` guards:
 *   #6 worktree spawn (`agent:worktree`) — TTY-free `git worktree add`
 *   #7 check stream (`agent:check`) — `bun run check` over SSE
 *   #18 ticket lifecycle (`agent:tickets`) — open/close/comment `.plan/` tickets
 *   tasks (`agent:tickets`) — create/list/update `.plan/` tickets
 *   #8 commit + finalize (`agent:commit` / `agent:finalize`) — pinned giwt only
 *
 * Every request is budgeted twice (ticket AC): 60 req/min per token and
 * 600 req/min global, via `src/middleware/rate-limit.ts`.
 */
import { Elysia, } from "elysia";
import type { Db, } from "../../db";
import type { RateLimiter, } from "../../middleware/rate-limit";
import { jsonResponse, } from "../../routes/http-utils";
import { type AgentActionMarker, finalizeAgentAction, } from "../audit";
import { requireAgentToken, type ResolvedAgentToken, } from "./auth";
import { checkRoutes, } from "./check";
import { commitRoutes, } from "./commit";
import { finalizeRoutes, } from "./finalize";
import { tasksRoutes, } from "./tasks";
import { ticketRoutes, } from "./tickets";
import type { AgentRouteOpts, } from "./types";
import { worktreeRoutes, } from "./worktree";
import { worktreeStatusRoutes, } from "./worktree-status-routes";

/** Options threaded into the agent surface (limiter seams for tests). */
export interface AgentApiOpts {
  database: Db;
  /** Overrides the 60/min per-token limiter (test seam). */
  perTokenLimiter?: RateLimiter;
  /** Overrides the 600/min global limiter (test seam). */
  globalLimiter?: RateLimiter;
  /** Git toplevel for worktree spawn (default: process.cwd()). */
  repoRoot?: string;
  spawnWorktree?: AgentRouteOpts["spawnWorktree"];
  removeWorktree?: AgentRouteOpts["removeWorktree"];
  measureDirectoryBytes?: AgentRouteOpts["measureDirectoryBytes"];
  /** Slot-queue override for the worktree route (test seam). */
  waitWorktreeSlot?: AgentRouteOpts["waitWorktreeSlot"];
  runCheck?: AgentRouteOpts["runCheck"];
  runGiwt?: AgentRouteOpts["runGiwt"];
  /** Patch reader for the commit secret-scan gate (tests inject a fake). */
  readStagedDiff?: AgentRouteOpts["readStagedDiff"];
  /** Byte cap for the patch the commit gate scans (default 1,000,000). */
  maxPatchBytes?: AgentRouteOpts["maxPatchBytes"];
  /** Added paths containing any substring skip the secret scan (fixtures). */
  secretScanAllowlist?: AgentRouteOpts["secretScanAllowlist"];
  /** Ticket file directory (defaults to `<repoRoot>/.plan/tickets`). */
  ticketsDir?: string;
}

/**
 * Agent API surface plugin (mounted under `/api/v1` in `elysia-app.ts`).
 * @param opts - database plus limiter/spawn seams
 * @param prefix - mount prefix (`/api/v1` in production)
 * @returns Elysia plugin with the agent routes.
 */
export function agentApiRoutes(opts: AgentApiOpts, prefix = "/api",): Elysia {
  const deps = {
    database: opts.database,
    perTokenLimiter: opts.perTokenLimiter,
    globalLimiter: opts.globalLimiter,
  };

  const subOpts: AgentRouteOpts = {
    ...deps,
    repoRoot: opts.repoRoot,
    spawnWorktree: opts.spawnWorktree,
    removeWorktree: opts.removeWorktree,
    measureDirectoryBytes: opts.measureDirectoryBytes,
    waitWorktreeSlot: opts.waitWorktreeSlot,
    runCheck: opts.runCheck,
    runGiwt: opts.runGiwt,
    readStagedDiff: opts.readStagedDiff,
    maxPatchBytes: opts.maxPatchBytes,
    secretScanAllowlist: opts.secretScanAllowlist,
    ticketsDir: opts.ticketsDir,
  };

  /** Stamp the guard's row with the handler's final outcome. */
  const closeAudit = async (ctx: unknown, result: string,): Promise<void> => {
    const marker = (ctx as { __agentAudit?: AgentActionMarker }).__agentAudit;
    if (!marker) { return; }
    await finalizeAgentAction(opts.database, {
      auditId: marker.auditId,
      result,
      durationMs: Date.now() - marker.startedAt,
    },);
  };

  return new Elysia({ name: "agent-api", },)
    // Registered BEFORE the routes: Elysia wraps every route declared after
    // the hook, including the mounted worktree/check sub-plugins. Guard
    // rejections carry no marker — their result is already final.
    .onAfterHandle(async (ctx,) => {
      const response = (ctx as { response: unknown }).response;
      const status = response instanceof Response ? response.status : 200;
      await closeAudit(ctx, status >= 400 ? "failure" : "success",);
    },)
    .onError(async (ctx,) => {
      await closeAudit(ctx, "failure",);
    },)
    .get(
      `${prefix}/agent/whoami`,
      async (ctx: unknown,) => {
        const token = ctx as { agentToken: ResolvedAgentToken };
        return jsonResponse({ data: { tokenId: token.agentToken.id, scope: token.agentToken.scope, }, },);
      },
      {
        beforeHandle: [requireAgentToken(deps,),],
        detail: {
          summary: "Identify the presented agent token",
          description:
            "Echoes the resolved agent token id and its scope tier after token auth. The identity probe for the /api/v1/agent surface.",
          tags: ["Agent API",],
        },
      },
    )
    .use(worktreeRoutes(subOpts, prefix,),)
    .use(worktreeStatusRoutes(subOpts, prefix,),)
    .use(checkRoutes(subOpts, prefix,),)
    .use(ticketRoutes(subOpts, prefix,),)
    .use(tasksRoutes(subOpts, prefix,),)
    .use(commitRoutes(subOpts, prefix,),)
    .use(finalizeRoutes(subOpts, prefix,),);
}
