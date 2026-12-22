// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface BackupOptions {
  keep?: number;
  skipFirstBootPromotion?: boolean;
}

/** Cheap change signature: max mtime + total bytes + file count of the copied set. */
function treeSignature(dir: string,): string | null {
  let maxMtime = 0;
  let bytes = 0;
  let files = 0;
  try {
    const walk = (current: string,): void => {
      for (const entry of fs.readdirSync(current, { withFileTypes: true, },)) {
        const full = path.join(current, entry.name,);
        if (full.endsWith(".lock",) || full.endsWith(".claim",) || full.endsWith(".tmp",)) { continue; }
        if (entry.isDirectory()) {
          walk(full,);
        } else {
          const stat = fs.statSync(full,);
          maxMtime = Math.max(maxMtime, stat.mtimeMs,);
          bytes += stat.size;
          files++;
        }
      }
    };
    walk(dir,);
  } catch {
    return null;
  }
  return `${maxMtime}:${bytes}:${files}`;
}

/**
 * Copy the instance dir into a timestamped backup, skipping unchanged content
 * and rotating to the last `keep` snapshots.
 * @returns the snapshot path, or null when skipped or when the copy failed
 * (best-effort: a null from the trigger-less direct caller means no snapshot)
 */
export function snapshot(
  instanceDir: string,
  stateRoot: string,
  slug: string,
  options?: BackupOptions,
): string | null {
  if (options?.skipFirstBootPromotion) { return null; }
  const backupRoot = path.join(stateRoot, "backups",);
  const slugPattern = new RegExp(
    `^${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&",)}-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z(?:-\\d+)?$`,
  );
  const listBackups = (): string[] => {
    try {
      return fs.readdirSync(backupRoot,).filter((e,) => slugPattern.test(e,)).sort();
    } catch {
      return [];
    }
  };
  const current = treeSignature(instanceDir,);
  const latest = listBackups().at(-1,);
  if (current !== null && latest) {
    try {
      if (fs.readFileSync(path.join(backupRoot, `.${slug}.sig`,), "utf8",) === current) {
        return path.join(backupRoot, latest,);
      }
    } catch {}
  }
  const ts = new Date().toISOString().replace(/[:.]/g, "-",);
  const base = path.join(backupRoot, `${slug}-${ts}`,);
  let dest = base;
  for (let n = 1; fs.existsSync(dest,); n++) { dest = `${base}-${String(n,).padStart(3, "0",)}`; }
  const tmp = dest + ".tmp";
  try {
    fs.mkdirSync(backupRoot, { recursive: true, mode: 0o700, },);
    fs.cpSync(instanceDir, tmp, {
      recursive: true,
      filter: (src,) => !src.endsWith(".lock",) && !src.endsWith(".claim",) && !src.endsWith(".tmp",),
    },);
    try {
      fs.chmodSync(tmp, 0o700,);
    } catch {}
    fs.renameSync(tmp, dest,);
  } catch {
    try {
      fs.rmSync(tmp, { recursive: true, force: true, },);
    } catch {}
    return null;
  }
  try {
    if (current !== null) {
      // Unique temp name + rename: a concurrent writer cannot leave a torn or
      // stale signature behind.
      const sigPath = path.join(backupRoot, `.${slug}.sig`,);
      const sigTmp = `${sigPath}.tmp.${process.pid}.${crypto.randomBytes(6,).toString("hex",)}`;
      fs.writeFileSync(sigTmp, current, { mode: 0o600, },);
      fs.renameSync(sigTmp, sigPath,);
    }
  } catch {}
  const keep = options?.keep ?? 3;
  try {
    const entries = listBackups();
    while (entries.length > Math.max(1, keep,)) {
      const old = entries.shift()!;
      fs.rmSync(path.join(backupRoot, old,), { recursive: true, force: true, },);
    }
  } catch {}
  return dest;
}

export function restore(backupPath: string, targetDir: string, options?: { force?: boolean },): boolean {
  if (!fs.existsSync(backupPath,)) { return false; }
  if (!options?.force) {
    try {
      if (fs.existsSync(targetDir,) && fs.readdirSync(targetDir,).length > 0) { return false; }
    } catch {
      return false;
    }
  }
  try {
    fs.cpSync(backupPath, targetDir, { recursive: true, },);
    return true;
  } catch {
    return false;
  }
}
