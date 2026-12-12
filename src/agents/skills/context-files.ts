// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Nested/JIT context files. For each workspace-relative target directory the
 * closest ancestor wins per filename; the same file found from several targets
 * is considered once, identical content at different paths is deduplicated,
 * and the result is capped by both bytes and tokens before it reaches a prompt.
 */
import { createHash, } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve, sep, } from "node:path";
import { skillFs, } from "./loader";
import type { SkillFs, SkillFsEntry, } from "./types";

/** Filenames discovered in nearest-first order within each target path. */
export const CONTEXT_FILENAMES = ["AGENTS.md", "CLAUDE.md", "GEMINI.md", ".cursorrules",] as const;

const DEFAULT_MAX_BYTES = 16 * 1024;
const DEFAULT_MAX_TOKENS = 4000;

/** One discovered context file with its measured budget cost. */
export interface ContextFile {
  /** Workspace-relative path. */
  path: string;
  content: string;
  bytes: number;
  tokens: number;
}

/** Budgeted discovery result. */
export interface ContextFileDiscovery {
  files: readonly ContextFile[];
  /** Files skipped because the byte or token budget was exhausted. */
  dropped: number;
  bytes: number;
  tokens: number;
}

/** Options for {@link discoverContextFiles}. */
export interface DiscoverContextFilesOptions {
  /** Workspace root; targets and emitted paths are relative to it. */
  root: string;
  /** Workspace-relative target directories; empty means the root itself. */
  targets?: readonly string[];
  maxBytes?: number;
  maxTokens?: number;
  fs?: SkillFs;
}

/**
 * Whether a resolved path remains inside the workspace root.
 * @param root - absolute workspace root
 * @param path - absolute candidate
 * @returns true when the candidate is the root or one of its descendants
 */
function inside(root: string, path: string,): boolean {
  const rel = relative(root, path,);
  return rel !== ".." && !rel.startsWith(`..${sep}`,) && !isAbsolute(rel,);
}

/**
 * Resolve accepted target directories; escapes and absolute paths are ignored.
 * @param root - absolute workspace root
 * @param targets - caller-supplied workspace-relative paths
 * @returns absolute directories, deduplicated
 */
function targetDirectories(root: string, targets: readonly string[],): readonly string[] {
  if (targets.length === 0) { return [root,]; }
  const dirs = new Set<string>();
  for (const target of targets) {
    if (typeof target !== "string" || isAbsolute(target,)) { continue; }
    const absolute = resolve(root, target,);
    if (inside(root, absolute,)) { dirs.add(absolute,); }
  }

  return [...dirs,];
}

/**
 * Whether a file is larger than the byte budget that is left.
 * @param fs - filesystem seam
 * @param path - absolute file path
 * @param remaining - bytes still available in the budget
 * @returns true when the file cannot fit; false when the seam reports no size
 */
async function exceedsByteBudget(fs: SkillFs, path: string, remaining: number,): Promise<boolean> {
  const stat = fs.stat;
  if (!stat) { return false; }
  try {
    const info = await stat.call(fs, path,);
    return info.size > remaining;
  } catch {
    // A file that cannot be stat-ed cannot be read either; the read reports it.
    return false;
  }
}
/**
 * Discover budgeted context files for one or more target directories.
 * @param options - see {@link DiscoverContextFilesOptions}
 * @returns nearest-first, deduplicated context files and budget accounting
 * @throws when the injected filesystem fails on a target directory
 */
export async function discoverContextFiles(
  options: DiscoverContextFilesOptions,
): Promise<ContextFileDiscovery> {
  const fs = options.fs ?? skillFs;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxTokens = options.maxTokens ?? DEFAULT_MAX_TOKENS;
  const candidates = new Map<string, number>();
  const dirs = new Map<string, readonly SkillFsEntry[]>();
  const root = resolve(options.root,);

  for (const target of targetDirectories(root, options.targets ?? [],)) {
    const found = new Set<string>();
    let dir = target;
    for (;;) {
      let entries = dirs.get(dir,);
      if (!entries) {
        entries = await fs.listEntries(dir,);
        dirs.set(dir, entries,);
      }

      for (const filename of CONTEXT_FILENAMES) {
        if (found.has(filename,) || !entries.some((entry,) => entry.isFile && entry.name === filename)) { continue; }
        const path = join(dir, filename,);
        const depth = relative(root, dir,).split(sep,).filter((part,) => part !== "").length;
        if (!candidates.has(path,)) { candidates.set(path, depth,); }
        found.add(filename,);
      }

      if (dir === root) { break; }
      const parent = dirname(dir,);
      if (!inside(root, parent,) || parent === dir) { break; }
      dir = parent;
    }
  }

  const ordered = [...candidates.entries(),].sort((a, b,) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const files: ContextFile[] = [];
  const hashes = new Set<string>();
  let bytes = 0;
  let tokens = 0;
  let dropped = 0;

  for (const [path,] of ordered) {
// hint: Logic changed on both sides. Requires understanding intent of each change.
    // Skip a file that cannot fit before reading it: reading first would
    // materialize the whole payload (plus a second UTF-8 copy) only to drop
    // it. Sizes are bytes; the token estimate is an upper bound (chars ≤ bytes).
    if (fs.stat) {
      const { size, } = await fs.stat(path,);
      if (bytes + size > maxBytes || tokens + Math.ceil(size / 4,) > maxTokens) {
        dropped += 1;
        continue;
      }
    }

    const content = await fs.readText(path,);
    const hash = createHash("sha256",).update(content,).digest("hex",);
    if (hashes.has(hash,)) { continue; }
    const costBytes = new TextEncoder().encode(content,).length;
    const costTokens = Math.ceil(content.length / 4,);
    if (bytes + costBytes > maxBytes || tokens + costTokens > maxTokens) {
      dropped += 1;
      continue;
    }

    hashes.add(hash,);
    bytes += costBytes;
    tokens += costTokens;
    files.push({ path: relative(root, path,), content, bytes: costBytes, tokens: costTokens, },);
  }

  return { files, dropped, bytes, tokens, };
}
