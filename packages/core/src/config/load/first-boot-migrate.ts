// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// One-time move of the checkout-level first-boot secrets file into the
// booting instance's state dir. Destination ownership is claimed with O_EXCL
// before the rename, so concurrent first boots cannot overwrite each other.

import fs from "node:fs";
import path from "node:path";
import { getLogger, } from "../../logger";

/** Outcome of one migration attempt. */
export type LegacyFirstBootMigration = "moved" | "absent" | "existed";

/**
 * Claim the destination with O_EXCL so only one instance migrates here.
 * @param target - Absolute promotion-file path.
 * @returns False when another instance already owns the destination.
 * @throws On any filesystem error other than EEXIST.
 */
function claimDestination(target: string,): boolean {
  try {
    const fd = fs.openSync(target, "wx", 0o600,);
    fs.closeSync(fd,);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") { return false; }
    throw error;
  }
}

/**
 * Move the checkout-level promotion file into this instance's state dir once.
 * A missing source, a symlink, or an already-claimed destination is a no-op;
 * the source is never overwritten and the destination is chmod 0600.
 * @param configDirectory - Checkout root holding the legacy promotion file.
 * @param promotionDirectory - This instance's state dir.
 * @param fileName - Promotion filename, owned by `first-boot.ts`.
 * @returns "moved", "absent" or "existed".
 * @throws On unexpected filesystem errors while claiming the destination.
 */
export function migrateLegacyFirstBootFile(
  configDirectory: string,
  promotionDirectory: string,
  fileName: string,
): LegacyFirstBootMigration {
  if (configDirectory === promotionDirectory) { return "absent"; }
  const log = getLogger().child({ module: "config", },);
  const legacy = path.join(configDirectory, fileName,);
  const target = path.join(promotionDirectory, fileName,);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(legacy,);
  } catch {
    return "absent";
  }

  if (stat.isSymbolicLink()) {
    log.warn(
      `first boot: refusing to migrate ${legacy} through a symlink; remove the link so secrets stay instance-scoped`,
    );

    return "absent";
  }

  if (!stat.isFile()) { return "absent"; }

  fs.mkdirSync(promotionDirectory, { recursive: true, mode: 0o700, },);
  if (!claimDestination(target,)) { return "existed"; }
  try {
    fs.renameSync(legacy, target,);
    fs.chmodSync(target, 0o600,);
  } catch (error) {
    // ponytail: two boots that both loaded the legacy file keep its secrets
    // in memory; only the rename winner migrates. Unique secrets under that
    // race need an O_EXCL claim on the SOURCE — add if observed in practice.
    try {
      fs.unlinkSync(target,);
    } catch {
      /* already gone */
    }

    log.warn(`first boot: could not migrate ${legacy} to ${target}; generating fresh secrets (${String(error,)})`,);
    return "existed";
  }

  log.info(`first boot: migrated ${fileName} from ${configDirectory} to ${target} (chmod 0600)`,);
  return "moved";
}
