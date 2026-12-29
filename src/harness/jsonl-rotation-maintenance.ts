// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Scheduled maintenance for rotated harness JSONL logs: idle sealing of a
 * non-empty hot tail and bounded collection of artifacts left unreferenced by
 * a crash mid-seal or a Windows EBUSY retire.
 *
 * Both operations run under the shared rotation claim. The sweeper only
 * removes files owned by the log kind that the manifest does not reference:
 * with no manifest only the legacy hot file/sidecar are protected, while an
 * unreadable manifest skips the pass (corrupt state is never guessed at).
 */
import fs from "node:fs";
import { join, } from "node:path";
import {
  manifestFilename,
  readRotationManifest,
  type RotationKind,
  type RotationManifest,
  sealHot,
  sidecarFilename,
  withRotationClaim,
} from "./jsonl-rotation";

/** Upper bound on unreferenced files removed by one sweep pass. */
export const SWEEP_MAX_FILES = 100;

type SweepSkip = "missing-dir" | "invalid-manifest";

interface SweepResult {
  /** Unreferenced artifact filenames removed this pass. */
  removed: string[];
  /** Set when the pass could not safely reason about the directory. */
  skipped: SweepSkip | null;
}

/** @returns the artifact names a manifest (or legacy state) protects from sweep */
function referencedArtifacts(kind: RotationKind, manifest: RotationManifest | null,): Set<string> {
  if (manifest === null) { return new Set<string>([`${kind}.jsonl`, `${kind}.idx`,],); }
  const referenced = new Set<string>([
    manifest.hot,
    sidecarFilename(manifest.hot,),
    manifestFilename(kind,),
  ],);

  for (const shard of manifest.shards) {
    referenced.add(shard.gz,);
    referenced.add(shard.idx,);
  }

  return referenced;
}

/** @returns true when `name` is a rotation artifact owned by `kind` */
function isOwnedArtifact(kind: RotationKind, name: string,): boolean {
  return name === `${kind}.jsonl` || name === `${kind}.idx` || name.startsWith(`${kind}-`,);
}

/**
 * Seal a non-empty hot tail on schedule (idle seal).
 * @param dir - harness directory
 * @param defaultHot - hot filename when no manifest exists
 * @param kind - log kind
 * @returns true when a shard was sealed
 */
export function sealIdleHot(dir: string, defaultHot: string, kind: RotationKind,): boolean {
  if (!fs.existsSync(dir,)) { return false; }
  return withRotationClaim(dir, kind, () => {
    const manifest = readRotationManifest(dir, kind,);
    const hot = manifest?.hot ?? defaultHot;
    const hotPath = join(dir, hot,);
    let size = 0;
    try {
      size = fs.statSync(hotPath,).size;
    } catch {
      return false;
    }

    if (size === 0) { return false; }
    sealHot(dir, kind, hot, manifest,);
    return true;
  },);
}

/**
 * Remove unreferenced rotation artifacts owned by `kind` (bounded per pass).
 * @param dir - harness directory
 * @param kind - log kind
 * @param maxFiles - per-pass removal cap
 * @returns removed filenames and the skip reason when nothing was inspected
 */
export function sweepUnreferencedShards(
  dir: string,
  kind: RotationKind,
  maxFiles = SWEEP_MAX_FILES,
): SweepResult {
  if (!fs.existsSync(dir,)) { return { removed: [], skipped: "missing-dir", }; }
  return withRotationClaim(dir, kind, () => {
    const manifestExists = fs.existsSync(join(dir, manifestFilename(kind,),),);
    const manifest = manifestExists ? readRotationManifest(dir, kind,) : null;
    if (manifestExists && manifest === null) { return { removed: [], skipped: "invalid-manifest", }; }
    const referenced = referencedArtifacts(kind, manifest,);

    const entries = fs.readdirSync(dir, { withFileTypes: true, },);
    const removed: string[] = [];
    for (const entry of entries) {
      if (removed.length >= maxFiles) { break; }
      const name = entry.name;
      if (!entry.isFile() || referenced.has(name,) || !isOwnedArtifact(kind, name,)) { continue; }
      try {
        fs.unlinkSync(join(dir, name,),);
        removed.push(name,);
      } catch { /* locked (Windows EBUSY) or already gone; retried next pass */ }
    }

    return { removed, skipped: null, };
  },);
}
