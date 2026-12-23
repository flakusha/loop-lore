// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * worktree-roots.ts — valid-worktree-root resolution shared by the turn
 * resolver (principal-scope.ts) and the project summary service.
 *
 * A root is valid when EITHER it sits strictly under the configured tree dir
 * (`[paths] tree` in giwt.toml, default `tree/`) — today's layout, preserved
 * byte-for-byte — OR it is a porcelain-registered non-master worktree at ANY
 * placement (sibling layout). Porcelain is the truth; unregistered paths are
 * refused at every placement. The master worktree (first stanza) is never a
 * turn/scope target, preserving today's confinement behavior.
 */
import { readFileSync, } from "node:fs";
import { basename, join, sep, } from "node:path";

/** One `git worktree list --porcelain` stanza. */
export interface PorcelainWorktree {
  path: string;
  headSha: string | null;
  branch: string | null;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
  /** First stanza = master/main worktree. */
  isMaster: boolean;
}

/** Parse porcelain output into stanzas (blank-line separated). */
export function parseWorktreePorcelain(text: string,): PorcelainWorktree[] {
  const entries: PorcelainWorktree[] = [];
  for (const stanza of text.split(/\n\s*\n/,)) {
    const field = (prefix: string,): string | undefined => {
      for (const line of stanza.split("\n",)) {
        if (line.startsWith(prefix,)) { return line.slice(prefix.length,).replace(/\r$/, "",); }
      }

      return undefined;
    };

    const wtPath = field("worktree ",);
    if (wtPath === undefined || wtPath === "") { continue; }
    const branchLine = field("branch ",) ?? null;
    entries.push({
      path: wtPath,
      headSha: field("HEAD ",) ?? null,
      branch: branchLine?.startsWith("refs/heads/",) ? branchLine.slice("refs/heads/".length,) : branchLine,
      bare: field("bare",) !== undefined,
      locked: /(^|\n)locked/.test(stanza,),
      prunable: /(^|\n)prunable/.test(stanza,),
      isMaster: entries.length === 0,
    },);
  }

  return entries;
}

/** Memoized configured tree dirs, keyed by repo root. */
const treeDirCache = new Map<string, string>();

/**
 * Read `[paths] tree` from giwt.toml at the repo root, minimally (no TOML
 * parser): the first `tree = "..."` assignment inside a `[paths]` section.
 * Falls back to `tree` on absence/malformation; an absolute form, or a
 * value with `..` segments beyond the single sibling form `../<name>`
 * (D-2: `<project-scope>/<worktree>` layouts, expressible ONLY via this
 * operator config — never via request input), also falls back.
 * @param repoRoot - canonical repo root holding giwt.toml
 * @returns the configured tree dir, default `"tree"`
 */
export function readConfiguredTreeDir(repoRoot: string,): string {
  const hit = treeDirCache.get(repoRoot,);
  if (hit !== undefined) { return hit; }
  let value = "tree";
  try {
    const text = readFileSync(join(repoRoot, "giwt.toml",), "utf8",);
    let inPaths = false;
    for (const raw of text.split("\n",)) {
      const line = raw.trim();
      if (line.startsWith("[",)) {
        inPaths = line === "[paths]";
        continue;
      }

      if (!inPaths) { continue; }
      const match = /^tree\s*=\s*"([^"]+)"/.exec(line,);
      if (match) {
        const candidate = match[1]!;
        const segs = candidate.split(/[\\/]/,);
        const sibling = segs.length === 2 && segs[0] === ".." && segs[1] !== "" && segs[1] !== "." && segs[1] !== "..";
        const plain = !segs.includes("..",) && segs.every((seg,) => seg !== "");
        if (!candidate.startsWith("/",) && (sibling || plain)) {
          value = candidate;
        }

        break;
      }
    }
  } catch {
    // No giwt.toml (or unreadable): the default layout applies.
  }

  treeDirCache.set(repoRoot, value,);
  return value;
}

/**
 * Strict `resolved` under `<root>/<treeDir>/` with the platform separator.
 * @param root - canonical repo root
 * @param resolved - canonical candidate root
 * @param treeDir - configured tree dir (default `"tree"`)
 * @param separator - platform separator (parameterised for Windows tests)
 */
export function isUnderConfiguredTreeDir(
  root: string,
  resolved: string,
  treeDir: string = "tree",
  separator: string = sep,
): boolean {
  const rel = treeDir.split(/[\\/]/,).join(separator,);
  return resolved.startsWith(`${root}${separator}${rel}${separator}`,);
}

/**
 * Validity predicate for a candidate worktree root (both sides canonical).
 * @param opts - canonical repo root, candidate, tree dir, registration flag
 * @param opts.canonicalRepoRoot - realpath of the repo root
 * @param opts.root - realpath of the candidate worktree
 * @param opts.registered - porcelain registered it as a non-master worktree
 * @param opts.treeDir - configured tree dir
 * @param opts.separator - platform separator
 * @returns true when the candidate may serve as a scope root
 */
export function isValidWorktreeRoot(opts: {
  canonicalRepoRoot: string;
  root: string;
  registered: boolean;
  treeDir?: string;
  separator?: string;
},): boolean {
  if (opts.root === opts.canonicalRepoRoot) { return false; }
  if (opts.registered) { return true; }
  return isUnderConfiguredTreeDir(opts.canonicalRepoRoot, opts.root, opts.treeDir ?? "tree", opts.separator ?? sep,);
}

/** Path basename accepting either separator (Windows porcelain ends `\`). */
export function worktreeBasename(p: string,): string {
  return basename(p.replaceAll("\\", "/",),);
}
