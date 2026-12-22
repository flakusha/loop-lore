// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import fs from "node:fs";
import path from "node:path";
import { snapshot, } from "../state-backup";
import { resolveInstanceSlugOrNull, resolveStateRoot, type ServerBind, type StateEnv, } from "../state-dir";

/** Marker at the state root recording the instance slug last used. */
export const LAST_SLUG_MARKER = ".last-slug";

export interface SlugBackupOptions {
  /** Read-only callers (token lookup) must not write. */
  skipFirstBootPromotion?: boolean;
}

function readMarker(markerPath: string,): string | null {
  try {
    const value = fs.readFileSync(markerPath, "utf8",).trim();
    return value === "" ? null : value;
  } catch {
    return null;
  }
}

function writeMarker(markerPath: string, slug: string,): void {
  const tmp = markerPath + ".tmp";
  fs.writeFileSync(tmp, slug + "\n", { mode: 0o600, },);
  try {
    fs.chmodSync(tmp, 0o600,);
  } catch {}
  fs.renameSync(tmp, markerPath,);
}

/**
 * Best-effort backup of the previous instance dir when the resolved slug
 * changed (the old dir is otherwise orphaned). Never throws: a failure logs a
 * warning and boot continues.
 * @param env - environment to read
 * @param server - resolved server bind
 * @param options - read-only callers suppress all writes
 * @returns the snapshot path when a backup was taken, else null
 */
export function backupStateBeforeSlugChange(
  env: StateEnv = process.env,
  server?: ServerBind,
  options?: SlugBackupOptions,
): string | null {
  if (options?.skipFirstBootPromotion) { return null; }
  try {
    const slug = resolveInstanceSlugOrNull(env, server,);
    if (slug === null) { return null; }
    const stateRoot = resolveStateRoot(env,);
    fs.mkdirSync(stateRoot, { recursive: true, mode: 0o700, },);
    const markerPath = path.join(stateRoot, LAST_SLUG_MARKER,);
    const previous = readMarker(markerPath,);
    if (previous === slug) { return null; }
    if (previous === null) {
      writeMarker(markerPath, slug,);
      return null;
    }
    const backup = snapshot(path.join(stateRoot, previous,), stateRoot, previous,);
    writeMarker(markerPath, slug,);
    if (backup === null) {
      console.warn(
        `state backup before instance slug change (${previous} -> ${slug}) failed; continuing`,
      );
    }
    return backup;
  } catch (error) {
    console.warn(`state backup before instance slug change failed: ${String(error,)}; continuing`,);
    return null;
  }
}
