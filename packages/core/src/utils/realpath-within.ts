// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared path-containment primitive: realpath through the nearest EXISTING
 * ancestor.
 *
 * `resolveReal` resolves a path to its real (symlink-free) absolute form.
 * When the path itself does not exist (the create case), it walks up to the
// hint: Logic changed on both sides. Requires understanding intent of each change.
 * nearest existing ancestor, realpaths that, and re-appends the
 * still-missing tail — an intermediate directory symlink IS resolved and can
 * therefore be caught by a containment check.
 *
 * A DANGLING symlink (the link node exists, its target does not) is the one
 * case realpath cannot resolve: the link is re-appended verbatim, so a
 * containment check sees the link path while the OS writes through the link
 * to the target. `resolveReal` therefore chases such a link explicitly —
 * target included, even when the target is missing — so the result is the
 * path the OS would really use.
 *
 * `realpathSync`, `lstatSync` and `readlinkSync` are imported as static
 * named imports: as probed and documented in `src/assistant/guard/sandbox.ts`,
 * such an import binds the function at module-link time, before the guard
 * sandbox can patch the `node:fs` module objects, so this helper always sees
 * the native calls regardless of module load order and cannot recurse through
 * the sandbox's own fs interceptors.
 *
 * @module realpath-within
 */
import { lstatSync, readlinkSync, realpathSync, } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep, } from "node:path";

/** Symlink hops one resolution may follow before it gives up (deny). */
const MAX_SYMLINK_HOPS = 40;

/**
 * Resolve a path to its real (symlink-free) absolute form.
 *
 * Returns null when the path (or any existing ancestor) cannot be resolved,
 * so callers can treat resolution failure as DENY.
 * @param input - Path to resolve.
 * @returns The real absolute path, or null on failure.
 */
// hint: Structural and logic conflict. Both design and behavior differ.
export function resolveReal(input: string,): string | null {
  return resolveRealFrom(input, 0,);
}

/**
 * Resolve with a hop budget: every chased symlink costs one hop, so a link
 * loop cannot spin forever.
 * @param input - Path to resolve.
 * @param depth - Symlink hops already spent.
 * @returns The real absolute path, or null on failure.
 */
function resolveRealFrom(input: string, depth: number,): string | null {
  if (depth > MAX_SYMLINK_HOPS) { return null; }

  const absolute = resolve(input,);
  try {
    return realpathSync(absolute,);
  } catch {
    // The path itself does not exist (or cannot be resolved): walk up to the
    // nearest existing ancestor and re-append the missing tail.
    return resolveFromAncestor(absolute, depth,);
  }
}

/**
 * Walk up to the nearest existing ancestor, realpath it, and re-append the
 * still-missing tail below it.
 * @param absolute - The absolute path to resolve.
 * @param depth - Symlink hops already spent.
 * @returns The real absolute path, or null on failure.
 */
function resolveFromAncestor(absolute: string, depth: number,): string | null {
  let current = absolute;
  const tail: string[] = [];
  while (true) {
    const parent = dirname(current,);
    if (parent === current) {
      try {
        return resolveTail(realpathSync(current,), tail, depth,);
      } catch {
        return null;
      }
    }

    tail.unshift(basename(current,),);
    current = parent;
    try {
      const realParent = realpathSync(current,);
      return resolveTail(realParent, tail, depth,);
    } catch {
      // keep walking up
    }
  }
}

/**
 * Re-append a still-missing tail to a real ancestor, resolving a symlink
 * that sits at the head of the tail.
 *
 * A missing tail component cannot be a symlink — except when the link node
 * exists and its target does not (a dangling link). Realpath cannot resolve
 * such a link, so the tail would be re-appended verbatim and the link would
 * escape the containment check. Here the link is chased explicitly.
 * @param realBase - Real path of the nearest existing ancestor.
 * @param tail - The still-missing components below that ancestor.
 * @param depth - Symlink hops already spent.
 * @returns The real path of the tail, or null when it cannot be resolved.
 */
function resolveTail(realBase: string, tail: string[], depth: number,): string | null {
  const [head, ...rest] = tail;
  if (head === undefined) { return realBase; }

  const candidate = join(realBase, head,);
  let link: string | null = null;
  try {
    if (lstatSync(candidate,).isSymbolicLink()) { link = readlinkSync(candidate,); }
  } catch {
    // The tail component is missing (the create case): nothing to chase.
    return join(realBase, ...tail,);
  }

  if (link === null) { return join(realBase, ...tail,); }

  // A dangling link: the target is where the OS ends up when it writes
  // through the link, so the target is what the containment check must see.
  const target = isAbsolute(link,) ? resolve(link,) : resolve(realBase, link,);
  return resolveRealFrom(join(target, ...rest,), depth + 1,);
}

/**
 * True when `candidate` is `root` itself or lies underneath it, judged after
 * symlink resolution on both sides (see {@link resolveReal}). An intermediate
 * directory symlink that leaves the root is rejected even when the
 * candidate's final component does not exist yet; a path that cannot be
 * resolved at all fails closed.
 * @param root - Absolute root directory (expected to exist).
 * @param candidate - Path to test (absolute or relative to cwd).
 * @returns true when the candidate is contained.
 */
export function isWithinReal(root: string, candidate: string,): boolean {
  const resolvedRoot = resolveReal(root,);
  if (resolvedRoot === null) { return false; }
  const resolved = resolveReal(candidate,);
  if (resolved === null) { return false; }
  return resolved === resolvedRoot || resolved.startsWith(`${resolvedRoot}${sep}`,);
}
