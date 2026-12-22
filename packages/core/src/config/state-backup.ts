// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface BackupOptions {
  keep?: number;
  force?: boolean;
  skipFirstBootPromotion?: boolean;
}

/** Content hash over the snapshot-eligible files of a directory tree. */
function treeSignature(dir: string,): string | null {
  try {
    const hash = crypto.createHash("sha256",);
    const buf = Buffer.allocUnsafe(64 * 1024,);
    const walk = (current: string, rel: string,): void => {
      const entries = fs.readdirSync(current, { withFileTypes: true, },)
        .filter((e,) => !e.name.endsWith(".lock",) && !e.name.endsWith(".claim",) && !e.name.endsWith(".tmp",))
        .sort((a, b,) => a.name.localeCompare(b.name,));
      for (const entry of entries) {
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
        const full = path.join(current, entry.name,);
        if (entry.isDirectory()) {
          hash.update(`d:${childRel}\0`,);
          walk(full, childRel,);
        } else if (entry.isFile()) {
          hash.update(`f:${childRel}\0`,);
          const fd = fs.openSync(full, "r",);
          try {
            let n = 0;
            while ((n = fs.readSync(fd, buf, 0, buf.length, null,)) > 0) {
              hash.update(buf.subarray(0, n,),);
            }
          } finally {
            fs.closeSync(fd,);
          }
        } else {
          hash.update(`o:${childRel}\0`,);
        }
      }
    };
    walk(dir, "",);
    return hash.digest("hex",);
  } catch {
    return null;
  }
}

export function snapshot(
  instanceDir: string,
  stateRoot: string,
  slug: string,
  options?: BackupOptions,
): string | null {
  if (options?.skipFirstBootPromotion) { return null; }
  const backupRoot = path.join(stateRoot, "backups",);
  const listBackups = (): string[] => {
    try {
      return fs.readdirSync(backupRoot,).filter((e,) => e.startsWith(slug + "-",) && !e.endsWith(".tmp",))
        .sort();
    } catch {
      return [];
    }
  };
  const current = treeSignature(instanceDir,);
  const latest = listBackups().at(-1,);
  if (current !== null && latest && treeSignature(path.join(backupRoot, latest,),) === current) {
    return path.join(backupRoot, latest,);
  }
  const ts = new Date().toISOString().replace(/[:.]/g, "-",);
  const dest = path.join(backupRoot, `${slug}-${ts}`,);
  const tmp = dest + ".tmp";
  try {
    fs.mkdirSync(backupRoot, { recursive: true, },);
    fs.cpSync(instanceDir, tmp, {
      recursive: true,
      filter: (src,) => !src.endsWith(".lock",) && !src.endsWith(".claim",) && !src.endsWith(".tmp",),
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
    const entries = listBackups();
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
