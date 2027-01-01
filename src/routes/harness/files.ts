// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/routes/harness/files.ts — approach C: read-only sandbox file tree
// (epic-browser-editor-support). One directory level per request, chrooted to
// the run's sandbox root via the realpath-hardened isWithin helper: `..`,
// absolute paths, and escaping symlinks are rejected; a symlink that itself
// escapes is skipped from listings rather than leaked. Writes never happen
// here — the editor (approach B) owns writes.

import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep, } from "node:path";

import type { HarnessRunRecord, } from "../../harness/types";
import { resolveTurnWorktreeRoot, } from "../../integrations/harness/repo-access/principal-scope";
import { principalKind, } from "../../middleware/principal-kind";
import { isWithin, } from "../../utils/is-within";

/** Deterministic cap on one listing: bounds both the JSON body and stat calls. */
const MAX_SANDBOX_ENTRIES = 512;

/** One listed sandbox entry (dirs carry size 0; both carry mtime). */
export interface SandboxFileEntry {
  name: string;
  /** Repo-relative path from the sandbox root, `/`-separated. */
  path: string;
  type: "file" | "dir";
  size: number;
  mtimeMs: number;
}

/** The `/files` response body. */
export interface SandboxFilesBody {
  /** Repo-relative sandbox root, so the client can build editor links. */
  root: string;
  /** The listed subdirectory, `""` for the root. */
  path: string;
  entries: SandboxFileEntry[];
  /** True when the directory held more than the cap; entries were cut off. */
  truncated: boolean;
}

/** Why a listing refused to run (route maps each to an HTTP status). */
export type SandboxFilesError =
  | { kind: "no-run" }
  | { kind: "no-sandbox" }
  | { kind: "escape" }
  | { kind: "not-found" }
  | { kind: "io"; message: string };

/**
 * The sandbox root of one run: a worktree run carries the canonical ref on
 * its record; the SAME resolver used at dispatch validates that ref against
 * `git worktree list` and confines the result under the repo's `tree/`.
 * Records written before worktree refs existed fall back to their stamped
 * `branch` — also a ref, never a path — so both routes go through the
 * resolver and a boot branch with no canonical worktree still refuses.
 * @param record - the run record from the exec log.
 * @param repoRoot - absolute repo root (server cwd).
 * @returns the absolute sandbox root, or null when the run has none.
 */
export async function sandboxRootForRun(
  record: HarnessRunRecord,
  repoRoot: string,
): Promise<string | null> {
  const ref = record.worktreeRef ?? record.branch;
  if (ref === null || ref === undefined || ref === "") { return null; }

  const resolution = await resolveTurnWorktreeRoot({
    principal: { kind: principalKind("internal-service",), userId: null, },
    worktreeRef: ref,
    repoRoot,
  },);

  if (!resolution.ok) { return null; }

  try {
    return fs.statSync(resolution.root,).isDirectory() ? resolution.root : null;
  } catch {
    return null;
  }
}

/**
 * List one directory level inside the sandbox.
 * @param root - absolute sandbox root.
 * @param relPath - requested subdirectory (`""` = root).
 * @returns up to 512 entries (dirs first, then alpha), a truncated flag, or the refusal.
 */
export async function listSandboxDir(
  root: string,
  relPath: string,
): Promise<Omit<SandboxFilesBody, "root"> | SandboxFilesError> {
  if (isAbsolute(relPath,) || relPath.split(/[\\/]/,).includes("..",)) {
    return { kind: "escape", };
  }

  // A POSIX filename may legitimately contain `\`, so the LITERAL path is
  // tried first; only when it does not exist do we retry treating `\` as a
  // separator (a Windows-authored request against a POSIX server).
  const candidates = [relPath,];
  if (relPath.includes("\\",)) { candidates.push(relPath.replaceAll("\\", "/",),); }

  let dir = resolve(root, relPath,);
  let dirents: fs.Dirent[] | undefined;
  let failure: unknown;
  for (const candidate of candidates) {
    const abs = resolve(root, candidate,);
    if (!isWithin(root, abs,)) {
      return { kind: "escape", };
    }

    try {
      dirents = await fsPromises.readdir(abs, { withFileTypes: true, },);
      dir = abs;
      break;
    } catch (error: unknown) {
      failure = error;
    }
  }

  if (dirents === undefined) {
    if (failure instanceof Error && (failure as NodeJS.ErrnoException).code === "ENOENT") {
      return { kind: "not-found", };
    }

    if (failure instanceof Error && (failure as NodeJS.ErrnoException).code === "ENOTDIR") {
      return { kind: "not-found", };
    }

    return { kind: "io", message: failure instanceof Error ? failure.message : String(failure,), };
  }

  // Sort dirent names first so the cap keeps a stable set across readdir
  // order, then stat ONLY the capped names (10^5 build outputs must not cost
  // 10^5 sequential stat syscalls). Escaping symlinks are still skipped below.
  const named = [...dirents,].sort((a, b,) => a.name.localeCompare(b.name,));
  const capped = named.slice(0, MAX_SANDBOX_ENTRIES,);
  const truncated = named.length > capped.length;

  const entries: SandboxFileEntry[] = [];
  for (const dirent of capped) {
    const abs = join(dir, dirent.name,);
    // Skip anything whose real path escapes the sandbox (escaping symlinks,
    // mount tricks). Skipping — not erroring — keeps the tree total: one bad
    // link never hides the rest of a run's files.
    if (!isWithin(root, abs,)) { continue; }

    let info;
    try {
      info = await fsPromises.stat(abs,);
    } catch {
      // Raced away (deleted between readdir and stat) — skip it.
      continue;
    }

    entries.push({
      name: dirent.name,
      path: toPosix(relative(root, abs,),),
      type: info.isDirectory() ? "dir" : "file",
      size: info.isFile() ? info.size : 0,
      mtimeMs: Math.round(info.mtimeMs,),
    },);
  }

  entries.sort((a, b,) => a.type === b.type ? a.name.localeCompare(b.name,) : a.type === "dir" ? -1 : 1);
  return { path: relPath, entries, truncated, };
}

/**
 * Resolve a run's sandbox listing end-to-end (route body).
 * @param opts - run id fetcher, repo root, and the requested subdirectory.
 * @returns the body with `root` filled in, or the refusal.
 */
export async function harnessRunFiles(opts: {
  runId: string;
  relPath: string;
  repoRoot: string;
  getRun: (runId: string,) => Promise<HarnessRunRecord | null>;
},): Promise<SandboxFilesBody | SandboxFilesError> {
  const record = await opts.getRun(opts.runId,);
  if (record === null) { return { kind: "no-run", }; }

  const root = await sandboxRootForRun(record, opts.repoRoot,);
  if (root === null) { return { kind: "no-sandbox", }; }

  const listed = await listSandboxDir(root, opts.relPath,);
  if ("kind" in listed) { return listed; }

  return { ...listed, root: toPosix(relative(opts.repoRoot, root,),), };
}

/** Windows separators have no place in wire paths. */
function toPosix(p: string,): string {
  return sep === "\\" ? p.split(sep,).join("/",) : p;
}
