// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Symlink-safe filesystem inspection helpers for the scratch janitor: lstat
 * walks, citation/lane/check-report collection and confined recursive delete.
 * Never follows symlinks.
 *
 * @module scratch-inspect
 */

import fs from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep, } from "node:path";
import { resolveReal, } from "../utils/realpath-within";
import { isSecretName, } from "./scratch-types";

export interface WalkStats {
  bytes: number;
  files: number;
  symlinks: number;
  hasGitCheckout: boolean;
  hasSecret: boolean;
  maxMtimeMs: number;
}

export function lstatOrNull(target: string,): fs.Stats | null {
  try {
    return fs.lstatSync(target,);
  } catch {
    return null;
  }
}

export function isWithinRoot(root: string, candidate: string,): boolean {
  const rel = relative(root, candidate,);
  return rel === "" || (!rel.startsWith(`..${sep}`,) && rel !== ".." && !isAbsolute(rel,));
}

export function inspectEntry(target: string, name: string,): WalkStats {
  const stats: WalkStats = {
    bytes: 0,
    files: 0,
    symlinks: 0,
    hasGitCheckout: name === ".git",
    hasSecret: isSecretName(name,),
    maxMtimeMs: 0,
  };

  const st = lstatOrNull(target,);
  if (st === null) { return stats; }
  stats.maxMtimeMs = st.mtimeMs;
  if (st.isSymbolicLink()) {
    stats.symlinks = 1;
    stats.bytes = st.size;
    return stats;
  }

  if (!st.isDirectory()) {
    stats.files = 1;
    stats.bytes = st.size;
    return stats;
  }

  let children: string[] = [];
  try {
    children = fs.readdirSync(target,);
  } catch {
    return stats;
  }

  for (const child of children) {
    const childPath = join(target, child,);
    const childStats = inspectEntry(childPath, child,);
    stats.bytes += childStats.bytes;
    stats.files += childStats.files;
    stats.symlinks += childStats.symlinks;
    stats.hasGitCheckout ||= childStats.hasGitCheckout;
    stats.hasSecret ||= childStats.hasSecret;
    if (childStats.maxMtimeMs > stats.maxMtimeMs) { stats.maxMtimeMs = childStats.maxMtimeMs; }
  }

  return stats;
}

export function collectCitationTokens(tmpRoot: string,): Set<string> {
  const tokens = new Set<string>();
  for (const dirName of ["intercom", "research",]) {
    const dir = join(tmpRoot, dirName,);
    const st = lstatOrNull(dir,);
    if (st === null || st.isSymbolicLink() || !st.isDirectory()) { continue; }
    let children: string[] = [];
    try {
      children = fs.readdirSync(dir,);
    } catch {
      continue;
    }

    for (const child of children) {
      if (!/\.(?:md|txt)$/i.test(child,)) { continue; }
      const filePath = join(dir, child,);
      const fileStat = lstatOrNull(filePath,);
      if (fileStat === null || fileStat.isSymbolicLink() || !fileStat.isFile()) { continue; }
      if (fileStat.size > 1_000_000) { continue; }
      let text = "";
      try {
        text = fs.readFileSync(filePath, "utf8",);
      } catch {
        continue;
      }

      for (const match of text.matchAll(/[A-Za-z0-9][A-Za-z0-9._-]{0,127}/g,)) {
        tokens.add(match[0],);
      }
    }
  }

  return tokens;
}

export function collectActiveNames(
  repoRoot: string,
  tmpRoot: string,
  nowMs: number,
  recentMs: number,
): Set<string> {
  const names = new Set<string>();
  const treeDir = join(repoRoot, "tree",);
  const treeStat = lstatOrNull(treeDir,);
  if (treeStat !== null && !treeStat.isSymbolicLink() && treeStat.isDirectory()) {
    try {
      for (const child of fs.readdirSync(treeDir,)) {
        const st = lstatOrNull(join(treeDir, child,),);
        if (st !== null && !st.isSymbolicLink()) { names.add(child,); }
      }
    } catch {
      // ignore unreadable worktree dir
    }
  }

  const intercomDir = join(tmpRoot, "intercom",);
  const intercomStat = lstatOrNull(intercomDir,);
  if (intercomStat !== null && !intercomStat.isSymbolicLink() && intercomStat.isDirectory()) {
    let children: string[] = [];
    try {
      children = fs.readdirSync(intercomDir,);
    } catch {
      children = [];
    }

    for (const child of children) {
      if (!child.startsWith("LANE-",) || !child.endsWith(".md",)) { continue; }
      const filePath = join(intercomDir, child,);
      const st = lstatOrNull(filePath,);
      if (st === null || st.isSymbolicLink() || !st.isFile()) { continue; }
      if (st.mtimeMs < nowMs - recentMs) { continue; }
      let text = "";
      try {
        text = fs.readFileSync(filePath, "utf8",);
      } catch {
        continue;
      }

      for (const match of text.matchAll(/[A-Za-z0-9][A-Za-z0-9._-]{0,127}/g,)) {
        names.add(match[0],);
      }
    }
  }

  return names;
}

export function collectCheckReportTargets(tmpRoot: string,): Set<string> {
  const targets = new Set<string>();
  for (const linkName of ["check-report.json", "check-report.latest.json",]) {
    const linkPath = join(tmpRoot, linkName,);
    targets.add(linkName,);
    const st = lstatOrNull(linkPath,);
    if (st === null || !st.isSymbolicLink()) { continue; }
    let link = "";
    try {
      link = fs.readlinkSync(linkPath,);
    } catch {
      continue;
    }

    const targetAbs = resolve(tmpRoot, link,);
    if (isWithinRoot(resolve(tmpRoot,), targetAbs,)) {
      const rel = relative(resolve(tmpRoot,), targetAbs,);
      targets.add(rel,);
      targets.add(basename(targetAbs,),);
    }
  }

  return targets;
}

export function safeDelete(
  target: string,
  confineRoot: string,
  errors: string[],
): boolean {
  const rootReal = resolveReal(confineRoot,);
  if (rootReal === null) {
    errors.push(`cannot resolve scratch root: ${confineRoot}`,);
    return false;
  }

  const parentReal = resolveReal(dirname(target,),);
  if (parentReal === null || !isWithinRoot(rootReal, parentReal,)) {
    errors.push(`refusing deletion outside scratch root: ${target}`,);
    return false;
  }

  const st = lstatOrNull(target,);
  if (st === null) { return true; }
  if (st.isSymbolicLink()) {
    errors.push(`refusing to delete symlink: ${target}`,);
    return false;
  }

  if (st.isDirectory()) {
    let children: string[] = [];
    try {
      children = fs.readdirSync(target,);
    } catch (error: unknown) {
      errors.push(`cannot read ${target}: ${error instanceof Error ? error.message : String(error,)}`,);
      return false;
    }

    for (const child of children) {
      if (!safeDelete(join(target, child,), confineRoot, errors,)) { return false; }
    }

    try {
      fs.rmdirSync(target,);
    } catch (error: unknown) {
      errors.push(`cannot remove ${target}: ${error instanceof Error ? error.message : String(error,)}`,);
      return false;
    }

    return true;
  }

  try {
    fs.unlinkSync(target,);
  } catch (error: unknown) {
    errors.push(`cannot remove ${target}: ${error instanceof Error ? error.message : String(error,)}`,);
    return false;
  }

  return true;
}
