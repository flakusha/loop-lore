// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `POST /api/v1/agent/finalize` — signed finalize through the pinned giwt CLI.
 *
 * The only mutation path is the pinned `finalize` subcommand with no force or
 * gate-skip flags. A failed or unsigned run is a 503 refusal, never a silent
 * success; no passphrase crosses the wire.
 */
import { Elysia, t, } from "elysia";
import { resolve, } from "node:path";
import { AgentTokenScope, } from "../../db/enums";
import {
  badRequestResponse,
  HttpStatus,
  internalErrorResponse,
  jsonError,
  jsonResponse,
  notFoundResponse,
} from "../../routes/http-utils";
import { ErrorResponse, } from "../../validation/schemas";
import { requireAgentScope, } from "./auth";
import { agentTokenOf, giwtBlockedBySigning, giwtFailure, runPinnedGiwt, } from "./commit";
import { redactRemoteUrl, } from "./remote-redact";
import type { AgentRouteOpts, GiwtResult, } from "./types";

const REF_RE = /^(?!-)[A-Za-z0-9._/-]+$/;

interface FinalizeBody {
  worktreeId: string;
  confirm?: boolean;
}

/** @param stdout - giwt stdout
 * @returns the merged sha when giwt prints one, otherwise null (unknown) */
function mergeHashOf(stdout: string,): string | null {
  return /(?:✅|ok finalize|merged)\s+([0-9a-f]{7,40})/i.exec(stdout,)?.[1] ?? null;
}

/** @param opts - database, repo root and injectable giwt runner
 * @param prefix - mount prefix (`/api/v1` in production)
 * @returns Elysia plugin with the `agent:finalize`-gated route */
export function finalizeRoutes(opts: AgentRouteOpts, prefix = "/api",): Elysia {
  const root = resolve(opts.repoRoot ?? process.cwd(),);
  const run = opts.runGiwt ?? runPinnedGiwt;
  const guard = requireAgentScope(AgentTokenScope.Finalize, opts,);

  return new Elysia({ name: "agent-finalize", },).post(
    `${prefix}/agent/finalize`,
    async (ctx,) => {
      const actor = agentTokenOf(ctx,);
      if (!actor) { return internalErrorResponse("Agent context missing",); }

      const body: FinalizeBody = ctx.body;
      if (body.confirm !== true) {
        return badRequestResponse("finalize requires confirm: true",);
      }

      const row = await opts.database
        .selectFrom("rsi_agent_worktrees",)
        .select(["branch",],)
        .where("id", "=", body.worktreeId,)
        .where("token_id", "=", actor.id,)
        .where("removed_at", "is", null,)
        .executeTakeFirst();

      if (!row) { return notFoundResponse("Unknown agent worktree",); }
      if (!REF_RE.test(row.branch,) || row.branch.includes("..",)) {
        return badRequestResponse("stored worktree branch is not a plain ref",);
      }

      const principal = { userId: actor.id, kind: "external-agent", isAdmin: false, };
      const resolveFn = opts.resolveWorkCredentials ?? (async (p, o,) => {
        const { resolveWorkCredentials, } = await import("../../harness/work-credentials");
        return resolveWorkCredentials(p, o ?? {},);
      });

      const unlockFn = opts.unlockGpg ?? (async (p, c, o,) => {
        const { unlockGpg, } = await import("../../harness/gpg-unlock");
        return unlockGpg(p, c, o ?? {},);
      });

      const creds = await resolveFn(principal, { cwd: root, },);

      const env: Record<string, string> = {};
      if (creds !== null) {
        const unlock = await unlockFn(principal, creds, { cwd: root, },);
        if (!unlock.ok) {
          return jsonError({
            message: unlock.error ?? "GPG unlock failed",
            status: HttpStatus.ServiceUnavailable,
          },);
        }

        env.GIT_AUTHOR_NAME = creds.authorName;
        env.GIT_AUTHOR_EMAIL = creds.authorEmail;
      }

      let result: GiwtResult;
      try {
        result = await run(
          Object.keys(env,).length > 0
            ? { cwd: root, command: "finalize", args: [row.branch,], env, }
            : { cwd: root, command: "finalize", args: [row.branch,], },
        );
      } catch (error) {
        return jsonError({
          message: error instanceof Error ? redactRemoteUrl(error.message,) : "giwt finalize failed to start",
          status: HttpStatus.ServiceUnavailable,
        },);
      }

      if (giwtBlockedBySigning(result,) || result.code !== 0) {
        return giwtFailure("finalize", result,);
      }

      return jsonResponse({
        data: {
          worktreeId: body.worktreeId,
          branch: row.branch,
          merged: true,
          hash: mergeHashOf(result.stdout,),
        },
      },);
    },
    {
      body: t.Object({
        worktreeId: t.String({ minLength: 1, maxLength: 120, },),
        confirm: t.Optional(t.Boolean(),),
      },),
      response: {
        200: t.Object({
          data: t.Object({
            worktreeId: t.String(),
            branch: t.String(),
            merged: t.Boolean(),
            hash: t.Union([t.String(), t.Null(),],),
          },),
        },),
        400: ErrorResponse,
        401: ErrorResponse,
        403: ErrorResponse,
        404: ErrorResponse,
        422: ErrorResponse,
        429: ErrorResponse,
        500: ErrorResponse,
        503: ErrorResponse,
      },
      beforeHandle: [guard,] as any,
      detail: {
        summary: "Finalize an agent worktree with pinned giwt",
        description:
          "Runs the repo's pinned giwt CLI `finalize <branch>` with no force or gate-skip flags. Requires agent:finalize scope and confirm: true; a pinentry, unsigned or failed run returns 503 and names `giwt gpg-unlock`.",
        tags: ["Agent API", "Finalize",],
      },
    },
  );
}
