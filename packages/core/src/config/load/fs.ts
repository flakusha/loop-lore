// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/load/fs.ts — Filesystem lookup helpers

import fs from "node:fs";
import path from "node:path";
import { findMainRepoRoot, } from "../../utils/git-worktree";
import { isProtectedSystemPath, } from "../protected-paths";
import { CONFIG_FILES, NETWORK_FS_PREFIXES, } from "./constants";

/**
 * Detect if a path is on a network filesystem.
 * Checks mount prefixes and /proc/mounts when available.
 * @param filePath
 * @returns boolean
 */
export function isNetworkFilesystem(filePath: string,): boolean {
  const normalized = path.normalize(filePath,);
  if (NETWORK_FS_PREFIXES.some((prefix,) => normalized.startsWith(prefix,))) {
    return true;
  }

  // Linux: check /proc/mounts for the path's device
  try {
    const mounts = fs.readFileSync("/proc/mounts", "utf8",);
    const lines = mounts.split("\n",);
    for (const line of lines) {
      const parts = line.split(" ",);
      const mountPoint = parts[1];
      const fsType = parts[2];
      if (mountPoint == null || fsType == null) { continue; }
      if (parts.length >= 3 && normalized.startsWith(mountPoint,)) {
        // Network filesystem types
        const networkTypes = [
          "nfs",
          "nfs4",
          "cifs",
          "smb",
          "smbfs",
          "fuse.s3fs",
          "fuse.gcsfuse",
          "fuse.sshfs",
          "fuse.s3",
          "fuse.efs",
          "fuse.juicefs",
          "fuse.goofys",
        ];

        for (const netType of networkTypes) {
          if (fsType === netType) { return true; }
        }
      }
    }
  } catch {
    // Not on Linux or /proc not available — fall through to prefix-only check
  }

  return false;
}

/**
 * @param cwd
 * @param fileNames
 * @returns void
 */
export function findConfigFile(cwd: string, fileNames: string[] = CONFIG_FILES,): { path: string; ext: string } | null {
  // Search project root, configs/ dir, and main repo root (for worktrees).
  const mainRoot = findMainRepoRoot(cwd,);
  const searchDirs = [cwd, path.join(cwd, "configs",),];
  if (mainRoot && mainRoot !== cwd) {
    searchDirs.push(mainRoot, path.join(mainRoot, "configs",),);
  }

  for (const dir of searchDirs) {
    for (const name of fileNames) {
      const fullPath = path.join(dir, name,);
      if (fs.existsSync(fullPath,)) {
        return { path: fullPath, ext: name.split(".",).pop() as string, };
      }
    }
  }

  return null;
}

/**
 * Resolve the per-instance config file named by LOOP_LORE_CONFIG, when set.
 * An explicit path that does not exist is a hard error: silently falling back
 * to the shared cwd config would boot the wrong instance.
 * @param cwd - project root the env path is resolved against when relative
 * @returns The explicit file and its extension, or null when unset/blank.
 */
export function explicitConfigFile(cwd: string,): { path: string; ext: string } | null {
  const raw = process.env.LOOP_LORE_CONFIG?.trim();
  if (!raw) { return null; }
  const resolved = path.resolve(cwd, raw,);
  if (isProtectedSystemPath(resolved,)) {
    process.stderr.write(
      `LOOP_LORE_CONFIG points to a protected system directory (${resolved}); falling back to default\n`,
    );

    return null;
  }

  if (!fs.existsSync(resolved,)) {
    throw new Error(`Explicit config file does not exist: ${resolved}`,);
  }

  return { path: resolved, ext: resolved.split(".",).pop() as string, };
}

/**
 * Directory holding domain configs (config.<domain>.*) for an instance.
 * With an explicit config file, domain configs live beside it: under
 * <configDir>/configs/, or in the config file own directory when that
 * directory is already named configs.
 * @param cwd - project root used when no explicit config file is given
 * @param explicitPath - resolved LOOP_LORE_CONFIG path, if any
 * @returns Absolute domain-config directory.
 */
export function domainConfigsDir(cwd: string, explicitPath?: string | null,): string {
  const dir = explicitPath ? path.dirname(path.resolve(cwd, explicitPath,),) : cwd;
  const root = path.basename(dir,) === "configs" ? path.dirname(dir,) : dir;
  return path.join(root, "configs",);
}

/**
 * Return the first existing path among candidate dirs, or null.
 * @param candidates
 * @returns void
 */
export function firstExisting(candidates: string[],): string | null {
  for (const candidate of candidates) {
    if (fs.existsSync(candidate,)) { return candidate; }
  }

  return null;
}
