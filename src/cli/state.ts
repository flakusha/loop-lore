// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Local instance state backup/restore behind `lolo state`. No server, token
 * or network; paths come from the shared state-dir resolvers.
 */

import { restore, snapshot, } from "@loop-lore/core/config/state-backup";
import { existsSync, readdirSync, statSync, } from "node:fs";
import path from "node:path";
import { resolveInstanceSlug, resolveStateRoot, sanitizeInstanceSlug, } from "../config/state-dir";
import type { HeadlessResult, } from "./headless";

/** Resolved locations for one instance target. */
export interface StateTarget {
  stateRoot: string;
  slug: string;
  instanceDir: string;
}

/**
 * Resolve the state root and target instance dir.
 * @param instance - explicit `--instance` slug; defaults to the current instance
 * @returns state root, slug, and instance dir
 */
export function resolveStateTarget(instance?: string,): StateTarget {
  const stateRoot = resolveStateRoot();
  const slug = instance === undefined ? resolveInstanceSlug() : sanitizeInstanceSlug(instance,);
  return { stateRoot, slug, instanceDir: path.join(stateRoot, slug,), };
}

function isNonEmptyDir(dir: string,): boolean {
  if (!existsSync(dir,)) { return false; }
  try {
    return readdirSync(dir,).length > 0;
  } catch {
    return false;
  }
}

/**
 * Snapshot the target instance dir into `<stateRoot>/backups/`.
 * @param instance - explicit `--instance` slug; defaults to the current instance
 * @returns backup + source instance dir paths, or a failure message
 */
export function backupInstanceState(
  instance?: string,
): HeadlessResult<{ backup: string; target: string }> {
  let target: StateTarget;
  try {
    target = resolveStateTarget(instance,);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }

  let backup: string | null;
  try {
    backup = snapshot(target.instanceDir, target.stateRoot, target.slug,);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error,);
    return { ok: false, error: `backup failed for ${target.instanceDir}: ${message}`, };
  }

  if (backup === null) {
    return { ok: false, error: `backup failed for ${target.instanceDir}`, };
  }

  return { ok: true, data: { backup, target: target.instanceDir, }, };
}

/**
 * Copy a backup dir into a target instance dir. Refuses a non-empty target
 * unless `force` is set.
 * @param backup - absolute path, or a name under `<stateRoot>/backups/`
 * @param options - force overwrite and explicit instance override
 * @returns backup + target paths, or a failure message
 */
export function restoreStateBackup(
  backup: string,
  options: { force?: boolean; instance?: string } = {},
): HeadlessResult<{ backup: string; target: string }> {
  let target: StateTarget;
  try {
    target = resolveStateTarget(options.instance,);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }

  const backupsRoot = path.resolve(target.stateRoot, "backups",);
  const backupPath = path.isAbsolute(backup,)
    ? path.resolve(backup,)
    : path.resolve(backupsRoot, backup,);

  if (!path.isAbsolute(backup,) && !backupPath.startsWith(backupsRoot + path.sep,)) {
    return { ok: false, error: `backup escapes the backups dir: ${backup}`, };
  }

  if (backupPath.endsWith(".tmp",)) {
    return { ok: false, error: `refusing temporary backup dir: ${backupPath}`, };
  }

  let isDir = false;
  try {
    isDir = statSync(backupPath,).isDirectory();
  } catch {
    return { ok: false, error: `backup not found: ${backupPath}`, };
  }

  if (!isDir) { return { ok: false, error: `backup is not a directory: ${backupPath}`, }; }

  if (!options.force && isNonEmptyDir(target.instanceDir,)) {
    return {
      ok: false,
      error: `target instance dir is not empty: ${target.instanceDir} (pass --force to overwrite)`,
    };
  }

  const restored = restore(backupPath, target.instanceDir, { force: options.force ?? false, },);
  if (!restored) {
    return {
      ok: false,
      error: `restore failed: could not copy ${backupPath} into ${target.instanceDir}`,
    };
  }

  return { ok: true, data: { backup: backupPath, target: target.instanceDir, }, };
}
