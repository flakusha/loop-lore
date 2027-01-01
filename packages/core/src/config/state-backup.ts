// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface BackupOptions {
  keep?: number;
  skipFirstBootPromotion?: boolean;
  /** Test seam: runs after the claim is won, before the copy starts. */
  onClaimed?: () => void;
  /** Test seam: removes one expired backup during retention. */
  removeBackup?: (dir: string,) => void;
}

/** Age after which an abandoned backup claim is treated as stale. */
export const BACKUP_STALE_CLAIM_MS = 5_000;

/**
 * Unlink an abandoned claim so O_EXCL can be retried. A claim naming a live
 * pid is never reclaimed, however old it is (the copy can legitimately run
 * past BACKUP_STALE_CLAIM_MS); a claim naming a dead pid, or a legacy
 * zero-byte claim older than BACKUP_STALE_CLAIM_MS, is unlinked.
 * @param claimPath - Claim file path inside the backups root.
 */
function reclaimStaleClaim(claimPath: string,): void {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(claimPath,);
  } catch {
    return;
  }

  if (stat.isSymbolicLink()) { return; }
  let content = "";
  try {
    content = fs.readFileSync(claimPath, "utf8",).trim();
  } catch {
    return;
  }

  const pid = Number(content,);
  if (Number.isInteger(pid,) && pid > 0 && String(pid,) === content) {
    try {
      process.kill(pid, 0,);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") { return; }
    }

    fs.unlinkSync(claimPath,);
    return;
  }

  if (content !== "") { return; }
  if (Date.now() - stat.mtimeMs <= BACKUP_STALE_CLAIM_MS) { return; }
  // ponytail: lstat/unlink is racy, but only a legacy stub older than the
  // threshold qualifies; add a dev/ino guard if a suspended snapshot ever
  // proves realistic.
  fs.unlinkSync(claimPath,);
}

function acquireClaim(claimPath: string,): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      reclaimStaleClaim(claimPath,);
    } catch {
      return false;
    }

    try {
      const fd = fs.openSync(claimPath, "wx", 0o600,);
      try {
        fs.writeFileSync(fd, `${process.pid}\n`,);
      } finally {
        fs.closeSync(fd,);
      }

      return true;
    } catch (error) {
      const contention = error instanceof Error && "code" in error && error.code === "EEXIST";
      if (!contention) { return false; }
    }
  }

  return false;
}

/** Large runtime state dirs excluded from snapshots (lossless shards stay on disk). */
const EXCLUDED_SNAPSHOT_DIRS: readonly string[] = ["harness",];

/** True for lock/claim/tmp files and anything under an excluded top-level dir. */
function excludedFromSnapshot(instanceDir: string, src: string,): boolean {
  if (src.endsWith(".lock",) || src.endsWith(".claim",) || src.endsWith(".tmp",)) { return true; }
  const rel = path.relative(instanceDir, src,);
  return EXCLUDED_SNAPSHOT_DIRS.some((dir,) => rel === dir || rel.startsWith(`${dir}${path.sep}`,));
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
        if (excludedFromSnapshot(dir, full,)) { continue; }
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
  try {
    fs.mkdirSync(backupRoot, { recursive: true, mode: 0o700, },);
  } catch {
    return null;
  }

  const claimPath = path.join(backupRoot, `.${slug}.claim`,);
  if (!acquireClaim(claimPath,)) {
    process.stderr.write(`state backup for ${slug} skipped: another instance holds the backup claim; continuing\n`,);
    return null;
  }

  try {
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
      } catch {
        // No stored signature yet (first backup) — fall through and back up
      }
    }

    const ts = new Date().toISOString().replace(/[:.]/g, "-",);
    const base = path.join(backupRoot, `${slug}-${ts}`,);
    let dest = base;
    for (let n = 1; fs.existsSync(dest,); n++) { dest = `${base}-${String(n,).padStart(3, "0",)}`; }
    const tmp = dest + ".tmp";
    options?.onClaimed?.();
    try {
      fs.cpSync(instanceDir, tmp, {
        recursive: true,
        filter: (src,) => !excludedFromSnapshot(instanceDir, src,),
      },);

      try {
        fs.chmodSync(tmp, 0o700,);
      } catch {
        // chmod best-effort — rename below is the commit point
      }

      fs.renameSync(tmp, dest,);
    } catch {
      try {
        fs.rmSync(tmp, { recursive: true, force: true, },);
      } catch {
        // temp cleanup after a failed copy — nothing to recover
      }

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
    } catch {
      // Signature persistence is best-effort — the backup itself already succeeded
    }

    const keep = options?.keep ?? 3;
    const removeBackup = options?.removeBackup ??
      ((dir: string,) => fs.rmSync(dir, { recursive: true, force: true, },));

    try {
      const entries = listBackups();
      while (entries.length > Math.max(1, keep,)) {
        const old = entries.shift()!;
        removeBackup(path.join(backupRoot, old,),);
      }
    } catch {
      // Retention pruning is best-effort — leftovers are pruned on a later boot
    }

    return dest;
  } finally {
    try {
      // Unlink only our own claim: a successor may already hold it.
      if (fs.readFileSync(claimPath, "utf8",).trim() === String(process.pid,)) {
        fs.unlinkSync(claimPath,);
      }
    } catch {
      // Claim release is best-effort — a stale claim only delays the next backup
    }
  }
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
