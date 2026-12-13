// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `POST /api/v1/agent/commit` — GPG-signed commit through the pinned giwt CLI.
 *
 * No direct git commit/merge, no `commit.gpgsign=false` / `-S none`, and no
 * stored passphrase: unlocking stays agent-side. A failed or unsigned run is
 * a 503 refusal, never a silent success.
 */
import { Elysia, t, } from "elysia";
import { resolve, sep, } from "node:path";
import { AgentTokenScope, } from "../../db/enums";
import {
  badRequestResponse,
  HttpStatus,
  internalErrorResponse,
  jsonError,
  jsonResponse,
  notFoundResponse,
} from "../../routes/http-utils";
import { requireAgentScope, type ResolvedAgentToken, } from "./auth";
import { scanPatchForSecrets, type ScanPatchOptions, } from "./secret-scan";
import type { AgentRouteOpts, GiwtInvocation, GiwtResult, ReadStagedDiff, } from "./types";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * `POST /api/v1/agent/commit` — GPG-signed commit through the pinned giwt CLI.
 *
 * No direct git commit/merge, no `commit.gpgsign=false` / `-S none`, and no
 * stored passphrase: unlocking stays agent-side. A failed or unsigned run is
 * a 503 refusal, never a silent success.
 */

/** Worktree branches come from our own DB but stay plain ref names. */
const REF_RE = /^(?!-)[A-Za-z0-9._/-]+$/;

// hint: Logic and cosmetic changes overlap. Resolve logic first, then reformat.
/** Byte cap on the patch scanned before an agent commit (over is refused). */
export const MAX_AGENT_PATCH_BYTES = 1_000_000;

/** Refuse an oversize staged diff before commit.
 * @param diff - staged unified diff
 * @param maxBytes - byte cap
 * @throws {Error} with a clear refusal when the diff is over the cap */
export function enforcePatchSizeCap(diff: string, maxBytes = MAX_AGENT_PATCH_BYTES,): void {
  const bytes = Buffer.byteLength(diff, "utf8",);
  if (bytes > maxBytes) {
    throw new Error(`staged patch is ${bytes} bytes, over the ${maxBytes}-byte cap; split the change`,);
  }
}

/** Scan a staged diff for credential material.
 * @param diff - staged unified diff
 * @param options - allowlist options
 * @returns secret hits (empty when clean) */
export function scanAgentPatch(
  diff: string,
  options: ScanPatchOptions = {},
): ReturnType<typeof scanPatchForSecrets> {
  return scanPatchForSecrets(diff, options,);
}

/** Read the staged diff for a worktree.
 * @param worktreePath - worktree directory
 * @returns unified diff text (may be empty)
 * @throws {Error} when git cannot read the diff */
export async function readStagedDiff(worktreePath: string,): Promise<string> {
  const child = Bun.spawn(
    ["git", "-C", worktreePath, "diff", "--cached", "--unified=5", "--no-color", "--no-ext-diff",],
    { stdin: "ignore", stdout: "pipe", stderr: "pipe", },
  );

  const [codeResult, stdoutResult, stderrResult,] = await Promise.allSettled([
    child.exited,
    new Response(child.stdout,).text(),
    new Response(child.stderr,).text(),
  ],);

  if (codeResult.status === "rejected") { throw codeResult.reason; }
  if (stdoutResult.status === "rejected") { throw stdoutResult.reason; }
  if (stderrResult.status === "rejected") { throw stderrResult.reason; }

  if (codeResult.value !== 0) {
    throw new Error(`git diff --cached failed (${codeResult.value}): ${stderrResult.value.trim().slice(-500,)}`,);
  }

  return stdoutResult.value;
}

/** Default patch reader: pinned giwt git passthrough diff at the worktree
 * path (staged + unstaged vs HEAD, so whatever commit-wt would include is
 * what gets scanned), bounded to `limitBytes` — over the limit fails
 * instead of truncating, so the scan never sees a partial patch.
 * @param args - repo root, worktree path and byte ceiling
 * @returns the full unified diff text
 * @throws {Error} when the CLI cannot start, exits nonzero, or exceeds the limit */
const defaultReadStagedDiff: ReadStagedDiff = async ({ cwd, path, limitBytes, },) => {
  const cli = resolve(cwd, "node_modules", "giwt", "src", "cli.ts",);
  const child = Bun.spawn([
    "bun",
    cli,
    "git",
    "diff",
    "HEAD",
    "--no-color",
  ], { cwd: path, stdin: "ignore", stdout: "pipe", stderr: "ignore", },);

  const reader = child.stdout.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value, } = await reader.read();
    if (done) { break; }
    total += value.length;
    if (total > limitBytes) {
      child.kill();
      throw new Error(`worktree patch exceeds the ${limitBytes}-byte scan bound`,);
    }

    chunks.push(value,);
  }

  const code = await child.exited;
  if (code !== 0) { throw new Error(`giwt git diff exited ${code}`,); }
  return new TextDecoder().decode(Buffer.concat(chunks.map((c,) => Buffer.from(c,)),),);
};

/** Read the guard-injected token from an Elysia handler context.
 * @param ctx - Elysia handler context
 * @returns the resolved token, or undefined when no guard ran */
export function agentTokenOf(ctx: object,): ResolvedAgentToken | undefined {
  if (!("agentToken" in ctx)) { return undefined; }
  const value: unknown = ctx.agentToken;
  if (typeof value !== "object" || value === null) { return undefined; }
  if (!("id" in value) || !("scope" in value)) { return undefined; }
  if (typeof value.id !== "string" || typeof value.scope !== "string") { return undefined; }
  // Shape checked above; Elysia handler type omits the guard-injected field.
  const token: ResolvedAgentToken = value as ResolvedAgentToken;
  return token;
}

/** Validated body shape (the Elysia schema is the runtime boundary). */
interface CommitBody {
  worktreeId: string;
  message?: string;
  messageFile?: string;
}

/** Default runner: pinned giwt CLI, stdin closed, no shell, no direct git.
 * @param invocation - whitelisted command and validated argv
 * @returns captured exit code and output
 * @throws {Error} when the pinned CLI cannot be started */
export async function runPinnedGiwt(
  { cwd, command, args, }: GiwtInvocation,
): Promise<GiwtResult> {
  const cli = resolve(cwd, "node_modules", "giwt", "src", "cli.ts",);
  const child = Bun.spawn(["bun", cli, command, ...args,], {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  },);

  const [codeResult, stdoutResult, stderrResult,] = await Promise.allSettled([
    child.exited,
    new Response(child.stdout,).text(),
    new Response(child.stderr,).text(),
  ],);

  if (codeResult.status === "rejected") { throw codeResult.reason; }
  if (stdoutResult.status === "rejected") { throw stdoutResult.reason; }
  if (stderrResult.status === "rejected") { throw stderrResult.reason; }

  return { code: codeResult.value, stdout: stdoutResult.value, stderr: stderrResult.value, };
}

/** @param result - giwt outcome
 * @returns true for a pinentry/GPG block or an unclear signature */
export function giwtBlockedBySigning(result: GiwtResult,): boolean {
  return /pinentry|gpg|signing failed|signature verification unclear/i.test(
    `${result.stdout}\n${result.stderr}`,
  );
}

/** @param action - route label for the refusal message
 * @param result - failed giwt outcome
 * @returns 503 with an unlock hint for signing blocks and a bounded output tail */
export function giwtFailure(action: "commit" | "finalize", result: GiwtResult,): Response {
  const detail = `${result.stdout}\n${result.stderr}`.trim().slice(-2_000,);
  const blocked = giwtBlockedBySigning(result,);
  return jsonError({
    message: blocked
      ? `${action} failed at GPG signing — run 'giwt gpg-unlock' first; the server never stores a passphrase.`
      : `${action} failed (giwt exit ${result.code})`,
    status: HttpStatus.ServiceUnavailable,
    data: { detail, },
  },);
}

/** @param stdout - giwt stdout
 * @returns the commit sha from its success line, or null when absent */
function commitHashOf(stdout: string,): string | null {
  return /(?:✅|ok commit-wt)\s+([0-9a-f]{7,40})/i.exec(stdout,)?.[1] ?? null;
}

/** @param file - caller-supplied path
 * @param root - repo toplevel
 * @returns true when the path stays inside the repo */
function insideRoot(file: string, root: string,): boolean {
  const absolute = resolve(root, file,);
  return absolute === root || absolute.startsWith(`${root}${sep}`,);
}

/** @param opts - database, repo root and injectable giwt runner
 * @param prefix - mount prefix (`/api/v1` in production)
 * @returns Elysia plugin with the `agent:commit`-gated route */
export function commitRoutes(opts: AgentRouteOpts, prefix = "/api",): Elysia {
  const root = resolve(opts.repoRoot ?? process.cwd(),);
  const run = opts.runGiwt ?? runPinnedGiwt;
  // hint: Logic changed on both sides. Requires understanding intent of each change.
  const guard = requireAgentScope(AgentTokenScope.Commit, opts,);

  return new Elysia({ name: "agent-commit", },).post(
    `${prefix}/agent/commit`,
    async (ctx,) => {
      const actor = agentTokenOf(ctx,);
      if (!actor) { return internalErrorResponse("Agent context missing",); }

      const body: CommitBody = ctx.body;
      const row = await opts.database
        .selectFrom("rsi_agent_worktrees",)
        .select(["branch", "path",],)
        .where("id", "=", body.worktreeId,)
        .where("token_id", "=", actor.id,)
        .where("removed_at", "is", null,)
        .executeTakeFirst();

      if (!row) { return notFoundResponse("Unknown agent worktree",); }
      if (!REF_RE.test(row.branch,) || row.branch.includes("..",)) {
        return badRequestResponse("stored worktree branch is not a plain ref",);
      }

      const message = typeof body.message === "string" ? body.message.trim() : "";
      const file = typeof body.messageFile === "string" ? body.messageFile.trim() : "";
      if ((message === "") === (file === "")) {
        return badRequestResponse("provide exactly one of message or messageFile",);
      }

      if (file !== "" && !insideRoot(file, root,)) {
        return badRequestResponse("messageFile must be inside the repository",);
      }

      if (!insideRoot(row.path, root,)) {
        return internalErrorResponse("stored worktree path escapes the repository",);
      }

      const maxPatchBytes = opts.maxPatchBytes ?? MAX_AGENT_PATCH_BYTES;
      const readDiff = opts.readStagedDiff ?? defaultReadStagedDiff;
      let diff: string;
      try {
        diff = await readDiff({ cwd: root, path: row.path, limitBytes: maxPatchBytes + 1, },);
      } catch {
        return jsonError({
          message: "could not read the worktree patch for the secret scan — refusing to commit unscanned",
          status: HttpStatus.ServiceUnavailable,
        },);
      }

      const patchBytes = Buffer.byteLength(diff,);
      if (patchBytes > maxPatchBytes) {
        return jsonError({
          message: `patch exceeds the ${maxPatchBytes}-byte agent commit cap`,
          status: HttpStatus.UnprocessableEntity,
          data: { bytes: patchBytes, limit: maxPatchBytes, },
        },);
      }

      const hits = scanPatchForSecrets(
        diff,
        opts.secretScanAllowlist === undefined
          ? {}
          : { allowlist: opts.secretScanAllowlist, },
      );

      if (hits.length > 0) {
        return jsonError({
          message: "patch contains credential material — commit refused",
          status: HttpStatus.UnprocessableEntity,
          data: { hits: hits.slice(0, 50,), },
        },);
      }

      const args = message !== ""
        ? [row.branch, "-m", message,]
        : [row.branch, "-F", file,];

      let result: GiwtResult;
      try {
        result = await run({ cwd: root, command: "commit-wt", args, },);
      } catch (error) {
        return jsonError({
          message: error instanceof Error ? error.message : "giwt commit-wt failed to start",
          status: HttpStatus.ServiceUnavailable,
        },);
      }

      if (giwtBlockedBySigning(result,) || result.code !== 0) {
        return giwtFailure("commit", result,);
      }

      const commitHash = commitHashOf(result.stdout,);
      if (commitHash === null) {
        return jsonError({
          message: "giwt commit-wt returned no commit hash — refusing to report success",
          status: HttpStatus.ServiceUnavailable,
          data: { detail: result.stdout.trim().slice(-2_000,), },
        },);
      }

      return jsonResponse({
        data: { worktreeId: body.worktreeId, branch: row.branch, commitHash, },
      },);
    },
    {
      body: t.Object({
        worktreeId: t.String({ minLength: 1, maxLength: 120, },),
        message: t.Optional(t.String({ minLength: 1, maxLength: 10_000, },),),
        messageFile: t.Optional(t.String({ minLength: 1, maxLength: 1_000, },),),
      },),
      beforeHandle: [guard,],
      detail: {
        summary: "Commit an agent worktree with pinned giwt",
        description:
          "Runs the pinned giwt CLI `commit-wt <branch>` with stdin closed and no GPG overrides. Before committing, the worktree patch vs HEAD is secret-scanned and size-capped; a patch that cannot be read, exceeds the cap, or contains credential material is refused and giwt is never called. Requires agent:commit scope; a pinentry, unsigned or failed run returns 503 and names `giwt gpg-unlock`.",
        tags: ["Agent API", "Commit",],
      },
    },
  );
}
