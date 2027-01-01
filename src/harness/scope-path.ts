// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Path confinement primitives shared by the worktree scope guard
 * (`worktree-scope.ts`) and the principal-aware repo-access resolver
 * (`repo-access/principal-scope.ts`).
 *
 * Split out so the resolver can import the checks without a
 * worktree-scope <-> repo-access module cycle: the guard now selects a
 * scope root for a server-issued principal through that resolver.
 *
 * @module scope-path
 */
import { realpath, } from "node:fs/promises";
import { resolve, sep, } from "node:path";
import { resolveReal, } from "../utils/realpath-within";

/**
 * A path argument resolves outside the harness worktree root and the call did
 * not escalate. Carries both paths so the refusal names what was refused.
 */
export class PathOutsideScopeError extends Error {
  /** The scope root the path was checked against. */
  readonly root: string;
  /** The rejected path (already resolved against the root). */
  readonly target: string;

  /**
   * @param root - Scope root the path was checked against.
   * @param target - Rejected resolved path.
   */
  constructor(root: string, target: string,) {
    super(
      `Path "${target}" resolves outside the worktree scope root "${root}" — pass requestRootChange: true to escalate explicitly`,
    );

    this.name = "PathOutsideScopeError";
    this.root = root;
    this.target = target;
  }
}

/**
 * Resolve `target` against `root` and verify it stays inside the root after
 * symlink resolution on both sides. A `../` traversal and a symlink escaping
 * the root both throw; a symlink that stays inside is accepted.
 *
 * A target whose final component does not exist yet (the common create case)
 * is resolved through its nearest EXISTING ancestor: that ancestor is
 * realpath'd and the missing tail re-appended lexically. An intermediate
 * directory symlink therefore cannot smuggle the target outside the root —
 * the ancestor walk lands on the symlinked directory and resolves it — while
 * a legitimately not-yet-created path inside the root stays allowed. Tail
 * components cannot themselves be symlinks: they do not exist.
 * @param root - Scope root (an existing directory).
 * @param target - Path to resolve; absolute or relative to the root.
 * @returns The realpath'd target path, for callers that want to use it.
 * @throws {PathOutsideScopeError} When the real target escapes the real root.
 */
export async function resolveWithinScope(root: string, target: string,): Promise<string> {
  const joined = resolve(root, target,);
  // Kick the root realpath off FIRST so its syscall overlaps the synchronous
  // nearest-existing-ancestor walk of the target — the two resolutions are
  // independent (the walk works on the lexical `joined`, not on `realRoot`).
  const realRootPromise = realpath(root,);
  const realTarget = resolveReal(joined,);
  const realRoot = await realRootPromise;

  if (realTarget === null) {
    // Unreachable while `root` exists: the ancestor walk always reaches the
    // root, and `realpath(root)` above has already thrown otherwise. Fail
    // closed rather than guessing.
    throw new PathOutsideScopeError(realRoot, joined,);
  }

  assertInside(realRoot, realTarget,);
  return realTarget;
}

/**
 * Boolean convenience around {@link resolveWithinScope}.
 * @param root - Scope root.
 * @param target - Path to check.
 * @returns True when the target resolves inside the root (nearest-existing-
 *   ancestor realpath on both sides).
 */
export async function isWithinScope(root: string, target: string,): Promise<boolean> {
  try {
    await resolveWithinScope(root, target,);
    return true;
  } catch {
    return false;
  }
}

/** Throw unless `target` equals `root` or lives underneath it.
 * @throws {PathOutsideScopeError} When the target escapes the root.
 */
function assertInside(root: string, target: string,): void {
  if (target === root || target.startsWith(`${root}${sep}`,)) { return; }
  throw new PathOutsideScopeError(root, target,);
}
