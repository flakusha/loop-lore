// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * repo-access/principal-guard.ts — the principal-aware wrapper around the
 * worktree scope guard.
 *
 * Split out of `principal-scope.ts` so the resolver module stays importable
 * by `harness/worktree-scope.ts` (which now selects a principal's scope root
 * through it) without a worktree-scope <-> repo-access module cycle.
 *
 * @module principal-guard
 */
import { assertParamsWithinScope, } from "../../../harness/worktree-scope";
import {
  type RepoAccessPrincipal,
  type RepoScopeResolution,
  resolveScopeRoot,
} from "./principal-scope";

/** Inputs for {@link assertParamsWithinPrincipalScope}. */
export interface PrincipalScopeInput {
  /** Tool name, for the underlying scope guard's escalation log line. */
  toolName: string;
  /** The SERVER-RESOLVED principal; never taken from params. */
  principal: RepoAccessPrincipal;
  /** Handler parameters; only path-named string values are inspected. */
  params: Record<string, unknown>;
  /** Explicit root for user-kind pass-through (until project spaces land). */
  explicitRoot?: string;
}

/**
 * Guard every path-bearing parameter of one tool invocation against the
 * root the SERVER-RESOLVED principal is entitled to. Delegates the path
 * walk to the existing worktree-scope guard; this wrapper contributes only
 * the per-kind root resolution. A `principal`-shaped key inside `params` is
 * inert data — it is never read (the AC: a param-supplied principal is
 * ignored).
 * @param input - see {@link PrincipalScopeInput}.
 * @returns the resolution result; `ok: false` when the root itself was
 *   refused (the caller audits + denies).
 * @throws {PathOutsideScopeError} When a path escapes the resolved root
 *   (rethrown from the underlying guard; escalation stays default-deny).
 */
export async function assertParamsWithinPrincipalScope(
  input: PrincipalScopeInput,
): Promise<RepoScopeResolution> {
  const resolution = await resolveScopeRoot(input.principal, input.explicitRoot,);
  if (!resolution.ok) {
    return resolution;
  }

  await assertParamsWithinScope({
    toolName: input.toolName,
    params: input.params,
    root: resolution.root,
    // The thread-bound subject rides the escalation audit line.
    subject: input.principal.threadId ?? undefined,
  },);

  return resolution;
}
