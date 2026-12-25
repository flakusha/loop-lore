// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Signing identity for the agent commit route: work-credential resolution,
 * GPG unlock, co-author trailers and the author env handed to giwt.
 *
 * The server never stores or sees a passphrase; it only asks the harness to
 * unlock the agent's key. Kept apart from the route so this stays one
 * auditable unit.
 */
import type { WorkCredentials, WorkPrincipal, } from "../../harness/work-credentials";
import { HttpStatus, jsonError, } from "../../routes/http-utils";
import type { AgentRouteOpts, GiwtInvocation, } from "./types";

/** Inputs for preparing one giwt commit-wt invocation. */
export interface PrepareCommitArgs {
  /** Agent token id: the credential principal. */
  tokenId: string;
  /** Repo toplevel, used as giwt cwd. */
  root: string;
  /** Stored branch name; the caller already validated it as a plain ref. */
  branch: string;
  /** Trimmed inline message ("" when `file` is used). */
  message: string;
  /** Trimmed message file path ("" when `message` is used). */
  file: string;
  /** Route seams; tests inject the credential resolver and unlock. */
  opts: Pick<AgentRouteOpts, "resolveWorkCredentials" | "unlockGpg">;
}

/** Prepared invocation, or the 503 refusal when the key cannot be unlocked. */
export type PrepareCommitResult =
  | { ok: true; invocation: GiwtInvocation }
  | { ok: false; response: Response };

/** Resolve work credentials, unlock GPG and assemble the commit-wt call.
 * @param args - branch, message, repo root and injectable seams
 * @returns the ready invocation, or a 503 response when unlock fails */
export async function prepareCommit(
  { tokenId, root, branch, message, file, opts, }: PrepareCommitArgs,
): Promise<PrepareCommitResult> {
  const principal: WorkPrincipal = { userId: tokenId, kind: "external-agent", isAdmin: false, };
  // Default seams stay dynamic: route tests must not load the harness/giwt
  // modules, and the heavy real implementations are only needed at runtime.
  const resolveFn = opts.resolveWorkCredentials ?? (async (p, o,) => {
    const { resolveWorkCredentials, } = await import("../../harness/work-credentials");
    return resolveWorkCredentials(p, o ?? {},);
  });

  const unlockFn = opts.unlockGpg ?? (async (p, c, o,) => {
    const { unlockGpg, } = await import("../../harness/gpg-unlock");
    return unlockGpg(p, c, o ?? {},);
  });

  const creds = await resolveFn(principal, { cwd: root, },);
  if (creds !== null) {
    const unlock = await unlockFn(principal, creds, { cwd: root, },);
    if (!unlock.ok) {
      return {
        ok: false,
        response: jsonError({
          message: unlock.error ?? "GPG unlock failed",
          status: HttpStatus.ServiceUnavailable,
        },),
      };
    }
  }

  const args = message !== ""
    ? [branch, "-m", messageWithCoAuthors(message, creds,),]
    : [branch, "-F", file,];

  const env = authorEnv(creds,);
  const invocation: GiwtInvocation = Object.keys(env,).length > 0
    ? { cwd: root, command: "commit-wt", args, env, }
    : { cwd: root, command: "commit-wt", args, };

  return { ok: true, invocation, };
}

/** @param message - non-empty inline message
 * @param creds - resolved credentials (null when none)
 * @returns the message with Co-authored-by trailers appended */
function messageWithCoAuthors(message: string, creds: WorkCredentials | null,): string {
  if (creds === null || creds.coAuthors.length === 0 || message === "") { return message; }
  const trailers = creds.coAuthors
    .map((c,) => `Co-authored-by: ${c.name} <${c.email}>`)
    .join("\n",);

  return `${message}\n\n${trailers}`;
}

/** @param creds - resolved credentials (null when none)
 * @returns GIT_AUTHOR_* env for giwt, empty when there is no identity */
function authorEnv(creds: WorkCredentials | null,): Record<string, string> {
  if (creds === null) { return {}; }
  return { GIT_AUTHOR_NAME: creds.authorName, GIT_AUTHOR_EMAIL: creds.authorEmail, };
}
