// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 256

/**
 * `POST /api/v1/agent/worktrees` — TTY-free spawn with sandbox caps.
 *
 * Uses `git worktree add` through Bun.spawn with stdin closed: no pinentry,
 * no prompts, no `giwt gpg-unlock` call. Worktrees live at
 * `tree/agent-<uuid>/` under the git toplevel and are registered in
 * `rsi_agent_worktrees` for the concurrency caps and the idle sweeper.
 * Over-cap spawns wait on the FIFO slot queue and surface their position
 * instead of failing instantly.
 */
import { Elysia, t, } from "elysia";
import { randomUUID, } from "node:crypto";
import { resolve, } from "node:path";
import { AgentTokenScope, } from "../../db/enums";
import { scrubEnv, } from "../../integrations/harness/env-scrub";
import {
  badRequestResponse,
  internalErrorResponse,
  jsonResponse,
} from "../../routes/http-utils";
import { safeJsonStringify, } from "../../utils";
import { probeAnnexAdvisory, } from "./annex-advisory";
import { requireAgentScope, } from "./auth";
import { type WorktreeSlotOutcome, worktreeSlotQueue, } from "./queue";
import { redactRemoteUrl, } from "./remote-redact";
import { MAX_WORKTREE_BYTES, measureDirectoryBytes, } from "./sandbox";
import type { AgentRouteOpts, RemoveArgs, SpawnArgs, SpawnResult, } from "./types";

import { readConfiguredTreeDir, } from "../../integrations/harness/repo-access/worktree-roots";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 256
/**
 * `POST /api/v1/agent/worktrees` — TTY-free spawn with sandbox caps.
 *
 * no prompts, no `giwt gpg-unlock` call. Worktrees live at
 * `tree/agent-<uuid>/` under the git toplevel and are registered in
 * `rsi_agent_worktrees` for the concurrency caps and the idle sweeper.
 * Over-cap spawns wait on the FIFO slot queue and surface their position
 * instead of failing instantly.
 */

/** Git ref / branch names we accept from an agent — no options or traversal. */
const REF_RE = /^(?!-)[A-Za-z0-9._/-]+$/;

/** A spawn failure with an HTTP status the caller can act on. */
export class AgentWorktreeError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message,);
    this.name = "AgentWorktreeError";
  }
}

/** @param text - git stderr/stdout
 * @returns true when git stopped at pinentry (the agent must unlock itself) */
function isGpgBlock(text: string,): boolean {
  return /pinentry|gpg|signing failed/i.test(text,);
}

/**
 * One TTY-free git invocation with the module's spawn policy (stdin closed,
 * scrubbed env). Shared by the resolve/fetch ladder and the spawn itself.
 * @param cwd - directory the command runs in
 * @param args - git arguments (without the `git` name)
 * @returns exit code and trimmed stderr/stdout detail.
 */
async function runGit(
  cwd: string,
  args: string[],
): Promise<{ code: number; detail: string; stdout: string }> {
  const child = Bun.spawn({
    cmd: ["git", ...args,],
    cwd,
    env: scrubEnv(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  },);

  const out = await new Response(child.stdout,).text();
  const err = await new Response(child.stderr,).text();
  return { code: await child.exited, detail: (err || out).trim(), stdout: out.trim(), };
}

/**
 * @param cwd - repo toplevel
 * @param base - ref the spawn wants to branch from
 * @returns true when the ref resolves to a commit locally (no network). */
async function resolveBase(cwd: string, base: string,): Promise<boolean> {
  const { code, } = await runGit(
    cwd,
    ["rev-parse", "--verify", "--quiet", `${base}^{commit}`,],
  );

  return code === 0;
}

/** @returns the repo's first configured remote name, or undefined when none. */
async function firstRemote(cwd: string,): Promise<string | undefined> {
  const { code, detail, } = await runGit(cwd, ["remote",],);
  if (code !== 0) { return undefined; }
  const first = detail.split("\n",)[0]?.trim();
  return first === "" ? undefined : first;
}

/**
 * Resolve-check the base ref, fetch the repo's configured remote once on a
 * miss, then retry resolution once. Fetch failures are never masked — their
 * detail (remote credentials redacted) rides on the actionable error — and
 * there is no retry beyond the
 * single fetch. Runs before `worktree add`, so this path never leaves a
 * partial worktree behind.
 * @param cwd - repo toplevel
 * @param base - base ref to make locally resolvable
 * @throws {AgentWorktreeError} 404 `base_unresolvable` when the ref still does
 * not resolve after the fetch, carrying the remote name, the base ref and any
 * fetch failure detail with remote credentials redacted.
 */
async function ensureBaseResolvable(cwd: string, base: string,): Promise<void> {
  if (await resolveBase(cwd, base,)) { return; }
  const remote = await firstRemote(cwd,);
  const fetch = await runGit(
    cwd,
    remote === undefined ? ["fetch", "--all",] : ["fetch", remote,],
  );

  if (await resolveBase(cwd, base,)) { return; }
  const remoteNote = remote === undefined
    ? "the repository has no configured remote"
    : `remote "${remote}"`;

  const fetchNote = fetch.code === 0
    ? ""
    : ` (fetch exited ${fetch.code}: ${redactRemoteUrl(fetch.detail,)})`;

  throw new AgentWorktreeError(
    `base ${base} does not resolve locally and ${remoteNote} could not provide it${fetchNote}`,
    404,
    "base_unresolvable",
  );
}

/** Default TTY-free spawn. Never touches GPG state.
 * @throws {AgentWorktreeError} 404 `base_unresolvable` when the base ref does
 * not resolve even after the resolve→fetch→retry ladder, 503
 * `gpg_unlock_required` / 409 `worktree_spawn_failed` when `git worktree add`
 * itself fails. */
export async function gitWorktreeAdd({ cwd, branch, base, path, }: SpawnArgs,): Promise<SpawnResult> {
  if (base) { await ensureBaseResolvable(cwd, base,); }
  const { code, detail, } = await runGit(cwd, [
    "worktree",
    "add",
    "-b",
    branch,
    path,
    ...(base ? [base,] : []),
  ],);

  if (code !== 0) {
    if (isGpgBlock(detail,)) {
      throw new AgentWorktreeError(
        "git requested GPG signing. Run `giwt gpg-unlock` in the agent's own session and retry.",
        503,
        "gpg_unlock_required",
      );
    }

    throw new AgentWorktreeError(
      redactRemoteUrl(detail,) || `git worktree add exited ${code}`,
      409,
      "worktree_spawn_failed",
    );
  }

  // Advisory only: the probe reports, it never fails the spawn.
  const annex = await probeAnnexAdvisory({ repoRoot: path, runGit, },);
  return annex === null ? {} : { annex, };
}

/** Default TTY-free removal. */
export async function gitWorktreeRemove({ cwd, path, }: RemoveArgs,): Promise<void> {
  const child = Bun.spawn({
    cmd: ["git", "worktree", "remove", "--force", path,],
    cwd,
    env: scrubEnv(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  },);

  await new Response(child.stdout,).text();
  await new Response(child.stderr,).text();
  await child.exited;
}

/** @param body - JSON-ready envelope
 * @param init - Response init (status + headers)
 * @returns Response carrying the safe-stringified body. */
function jsonEnvelope(body: unknown, init: ResponseInit,): Response {
  const payload = safeJsonStringify(body,);
  return new Response(payload.ok ? payload.value : "{}", init,);
}

/** @param denied - the slot-queue rejection
 * @returns 429 envelope with the waiter's queue position. */
function capacityExceeded(denied: Extract<WorktreeSlotOutcome, { acquired: false }>,): Response {
  return jsonEnvelope({
    error: "capacity_exceeded",
    message: denied.reason,
    position: denied.position,
    retryAfterSec: denied.retryAfterSec,
  }, {
    status: 429,
    headers: {
      "content-type": "application/json",
      "Retry-After": String(denied.retryAfterSec,),
    },
  },);
}

/** @param opts - database + injectable spawn/measure seams
 * @param prefix - mount prefix (`/api/v1` in production)
 * @returns Elysia plugin with the worktree spawn route. */
export function worktreeRoutes(opts: AgentRouteOpts, prefix = "/api",) {
  const root = opts.repoRoot ?? process.cwd();
  const spawn = opts.spawnWorktree ?? gitWorktreeAdd;
  const remove = opts.removeWorktree ?? gitWorktreeRemove;
  const measure = opts.measureDirectoryBytes ?? measureDirectoryBytes;
  const waitSlot = opts.waitWorktreeSlot ?? worktreeSlotQueue.waitForWorktreeSlot;

  return new Elysia({ name: "agent-worktree", },)
    .post(
      `${prefix}/agent/worktrees`,
      async (ctx: any,) => {
        const agent = ctx.agentToken as { id: string } | undefined;
        if (!agent) { return internalErrorResponse("Agent context missing",); }

        const { branch, base, } = ctx.body as { branch: string; base?: string };
        if (
          !REF_RE.test(branch,) || branch.includes("..",) ||
          (base !== undefined && (!REF_RE.test(base,) || base.includes("..",)))
        ) {
          return badRequestResponse("branch/base must be a plain git ref name",);
        }

        const request = ctx.request instanceof Request ? ctx.request : undefined;
        const slot = await waitSlot({
          database: opts.database,
          tokenId: agent.id,
          now: opts.now,
          signal: request?.signal,
        },);

        if (!slot.acquired) { return capacityExceeded(slot,); }

        const id = randomUUID();
        const path = resolve(root, readConfiguredTreeDir(root,), `agent-${id}`,);
        try {
          const outcome = await spawn({ cwd: root, branch, base, path, },);
          const bytes = await measure(path, MAX_WORKTREE_BYTES,);
          if (bytes > MAX_WORKTREE_BYTES) {
            await remove({ cwd: root, path, },);
            return jsonEnvelope({ error: "worktree_too_large", message: "worktree exceeds 500MB", }, {
              status: 413,
              headers: { "content-type": "application/json", },
            },);
          }

          await opts.database.insertInto("rsi_agent_worktrees",).values({
            id,
            token_id: agent.id,
            branch,
            path,
            disk_bytes: bytes,
          },).execute();

          return jsonResponse({
            data: { worktreeId: id, path, branch, ...(outcome.annex === undefined ? {} : { annex: outcome.annex, }), },
          }, 201,);
        } catch (error) {
          if (error instanceof AgentWorktreeError) {
            return jsonEnvelope({ error: error.code, message: redactRemoteUrl(error.message,), }, {
              status: error.status,
              headers: { "content-type": "application/json", },
            },);
          }

          return internalErrorResponse(
            "worktree spawn failed",
            error instanceof Error ? { message: redactRemoteUrl(error.message,), } : undefined,
          );
        }
      },
      {
        body: t.Object({
          branch: t.String({ minLength: 1, maxLength: 120, },),
          base: t.Optional(t.String({ minLength: 1, maxLength: 120, },),),
        },),
        response: t.Object({
          data: t.Object({
            worktreeId: t.String(),
            path: t.String(),
            branch: t.String(),
            annex: t.Optional(t.Object({
              dropped: t.Number(),
              sample: t.Array(t.String(),),
              note: t.Optional(t.String(),),
            },),),
          },),
        },),
        beforeHandle: [requireAgentScope(AgentTokenScope.Worktree, opts,),] as any,
        detail: {
          summary: "Spawn a TTY-free agent worktree",
          description:
            "Creates <configured-tree-dir>/agent-<uuid>/ ([paths] tree in giwt.toml, default tree/) with git worktree add (stdin closed), registers it for sandbox caps, and returns worktreeId/path/branch. Over-cap requests wait on a FIFO slot queue and answer 429 with the waiter position and Retry-After. Never invokes giwt gpg-unlock.",
          tags: ["Agent API", "Worktree",],
        },
      },
    );
}
