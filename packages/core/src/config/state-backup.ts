// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import fs from "node:fs";
import path from "node:path";

export interface BackupOptions {
  keep?: number;
  force?: boolean;
  skipFirstBootPromotion?: boolean;
}

export function snapshot(
  instanceDir: string,
  stateRoot: string,
  slug: string,
  options?: BackupOptions,
): string | null {
  if (options?.skipFirstBootPromotion) { return null; }
  const backupRoot = path.join(stateRoot, "backups",);
  const ts = new Date().toISOString().replace(/[:.]/g, "-",);
  const dest = path.join(backupRoot, `${slug}-${ts}`,);
  const tmp = dest + ".tmp";
  try {
    fs.mkdirSync(backupRoot, { recursive: true, },);
    fs.cpSync(instanceDir, tmp, {
      recursive: true,
      filter: (src,) => !src.endsWith(".lock",) && !src.endsWith(".claim",),
    },);
    fs.renameSync(tmp, dest,);
  } catch {
    try {
      fs.rmSync(tmp, { recursive: true, force: true, },);
    } catch {}
    return null;
  }
  const keep = options?.keep ?? 3;
  try {
    const entries = fs.readdirSync(backupRoot,).filter((e,) => e.startsWith(slug + "-",)).sort();
    while (entries.length > keep) {
      const old = entries.shift()!;
      fs.rmSync(path.join(backupRoot, old,), { recursive: true, force: true, },);
    }
  } catch {}
  return dest;
}

export function restore(backupPath: string, targetDir: string, options?: { force?: boolean },): boolean {
  if (!options?.force) {
    try {
      if (fs.existsSync(targetDir,) && fs.readdirSync(targetDir,).length > 0) { return false; }
    } catch {}
  }
  try {
    fs.cpSync(backupPath, targetDir, { recursive: true, },);
    return true;
  } catch {
    return false;
  }
}

export const backupStateDir = snapshot;
export const restoreStateDir = restore;
