// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Advisory free-space warning for the per-worktree cargo target directories.
 *
 * The per-worktree `CARGO_TARGET_DIR` lives under the OS tmpdir; on hosts
 * where `/tmp` is a RAM-backed volume (zram/tmpfs) a runaway target
 * directory eats memory, not disk. This module never deletes anything —
 * `freeSpaceWarning()` reports when the filesystem holding the cargo target
 * directory is below a floor, with a listing of the existing `cargo-*`
 * directories and the literal cleanup command, and returns `undefined` when
 * there is nothing to say. A statfs failure is reported as a neutral note,
 * never thrown: the check is advisory and must not break a build.
 *
 * Pure message/floor helpers are exported separately so tests cover the
 * wording without touching the filesystem.
 */

import { existsSync, readdirSync, statfsSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { dirname, join, } from "node:path";

export const GIB = 2 ** 30;
const MIN_FLOOR_BYTES = 10 * GIB;
const FLOOR_FRACTION = 0.1;
const FLOOR_ENV = "CHECK_FREE_SPACE_FLOOR_BYTES";

/**
 * A note ready for the check runner's non-blocking channel (`{ level, message }`).
 * @typedef {object} FreeSpaceNote
 * @property {"warn" | "info"} level - advisory severity
 * @property {string} message - human-readable note text
 */

/**
 * Human-readable byte count in GiB with one decimal.
 * @param {number} bytes - byte count
 * @returns {string} e.g. `"12.3 GiB"`
 */
export function humanGiB(bytes,) {
  return `${(bytes / GIB).toFixed(1,)} GiB`;
}

/**
 * Default floor: the larger of 10 GiB and 10% of the filesystem size.
 * @param {number} totalBytes - filesystem total size in bytes
 * @returns {number} floor in bytes
 */
export function defaultFloorBytes(totalBytes,) {
  return Math.max(MIN_FLOOR_BYTES, Math.floor(totalBytes * FLOOR_FRACTION,),);
}

/**
 * Parse `CHECK_FREE_SPACE_FLOOR_BYTES`: a positive integer wins, anything
 * else (missing, zero, negative, fractional, garbage) is ignored.
 * @param {string | undefined} [raw] - env value; defaults to the live env
 * @returns {number | undefined} floor in bytes, or undefined when unset/invalid
 */
export function floorBytesFromEnv(raw = process.env[FLOOR_ENV],) {
  if (raw === undefined || raw === "") { return undefined; }
  const parsed = Number(raw,);
  return Number.isInteger(parsed,) && parsed > 0 ? parsed : undefined;
}

/**
 * Names of the existing per-worktree cargo target directories under `dir`
 * (`cargo-*`, names only — never sized recursively). Read failure yields an
 * empty list; the cleanup hint degrades gracefully.
 * @param {string} [dir] - directory to scan; defaults to the OS tmpdir
 * @returns {string[]} sorted directory names
 */
export function cargoTargetDirNames(dir = tmpdir(),) {
  try {
    return readdirSync(dir,).filter((name,) => name.startsWith("cargo-",)).sort();
  } catch {
    return [];
  }
}

/**
 * Build the warning message. Pure: no filesystem access, all inputs given.
 * States the checked path, filesystem type and total/free bytes, the floor,
 * that cargo targets live under the tmpdir (RAM-backed on this class of
 * host), and the cleanup hint with names, count and the literal command.
 * @param {object} facts - measured filesystem and inventory facts
 * @param {string} facts.path - the path that was checked
 * @param {number} facts.fsType - statfs filesystem type identifier
 * @param {number} facts.totalBytes - filesystem total size
 * @param {number} facts.freeBytes - filesystem free bytes
 * @param {number} facts.floorBytes - the floor that was applied
 * @param {string[]} [facts.cargoDirs] - existing `cargo-*` dir names
 * @param {string} [facts.cargoRoot] - dir the cargo targets live under
 * @returns {string} the warning message
 */
export function buildFreeSpaceMessage(
  { path, fsType, totalBytes, freeBytes, floorBytes, cargoDirs, cargoRoot, },
) {
  const root = cargoRoot ?? tmpdir();
  const names = cargoDirs ?? [];
  const listing = names.length > 0 ? names.join(" ",) : "(none)";
  const rmTargets = names.length > 0 ? names.map((n,) => join(root, n,)).join(" ",) : "(none)";
  return [
    `Low free space: "${path}" sits on a filesystem (type 0x${fsType.toString(16,)}) with ${
      humanGiB(freeBytes,)
    } free of ${humanGiB(totalBytes,)}, below the ${humanGiB(floorBytes,)} floor.`,
    `Cargo target directories live under the tmpdir (${root}) — on this class of host that volume is RAM-backed (zram), so large target dirs consume memory.`,
    `Found ${names.length} existing cargo target dir(s): ${listing}. Remove stale ones with: rm -rf ${rmTargets}`,
  ].join(" ",);
}

/**
 * Nearest existing ancestor of `dir`, itself included — a fresh per-worktree
 * target dir does not exist before the first build, but its filesystem is
 * already mounted above it.
 * @param {string} dir - path to start from
 * @returns {string} the first existing path on the way to the filesystem root
 */
function nearestExistingAncestor(dir,) {
  let current = dir;
  for (;;) {
    try {
      if (existsSync(current,)) { return current; }
    } catch {
      return current;
    }
    const parent = dirname(current,);
    if (parent === current) { return current; }
    current = parent;
  }
}

/**
 * Advisory free-space check for the filesystem holding `dir` (its nearest
 * existing ancestor when the dir itself does not exist yet). Returns
 * `undefined` when free space is at or above the floor; a `{ level: "warn",
 * message }` note when below it; a neutral `{ level: "info", message }` note
 * when statfs fails. Never throws.
 *
 * Floor resolution: explicit `floorBytes` option wins, then
 * `CHECK_FREE_SPACE_FLOOR_BYTES` (positive integers only; invalid values are
 * ignored), then `max(10 GiB, 10% of filesystem size)`.
 * @param {string} dir - directory whose filesystem is checked (e.g. the
 *   resolved `CARGO_TARGET_DIR`)
 * @param {object} [options]
 * @param {number} [options.floorBytes] - explicit floor override in bytes
 * @returns {FreeSpaceNote | undefined}
 */
export function freeSpaceWarning(dir, { floorBytes, } = {},) {
  let stats;
  try {
    stats = statfsSync(nearestExistingAncestor(dir,),);
  } catch (error) {
    const reason = error?.code ?? error?.message ?? "statfs failed";
    return {
      level: "info",
      message:
        `Free-space check skipped for "${dir}": statfs unavailable (${reason}); free space could not be verified.`,
    };
  }
  const totalBytes = stats.blocks * stats.bsize;
  const freeBytes = stats.bfree * stats.bsize;
  const floor = floorBytes ?? floorBytesFromEnv() ?? defaultFloorBytes(totalBytes,);
  if (freeBytes >= floor) { return undefined; }
  return {
    level: "warn",
    message: buildFreeSpaceMessage({
      path: dir,
      fsType: stats.type,
      totalBytes,
      freeBytes,
      floorBytes: floor,
      cargoDirs: cargoTargetDirNames(),
      cargoRoot: tmpdir(),
    },),
  };
}
