// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { getAssetFilePath, } from "@loop-lore/assets/assets/service/file-system";
import { isWithinReal, } from "@loop-lore/core/utils/realpath-within";
import { getChildLogger, } from "../../logger";
import { addChecksum, } from "./helpers";
import type { ExportContext, } from "./types";

/** Canonical skip reason recorded when a row's storage path leaves the root. */
export const OUTSIDE_STORAGE_ROOT = "outside_storage_root";

/**
 * Export the user's assets into `zip/assets/` by copying their storage
 * files. Populates `ctx.counts.assets` with the number of assets actually
 * exported.
 *
 * `assets.storage_path` is DB-controlled, so every read is contained the
 * same way the asset service contains its own reads/writes
 * (`getAssetFilePath` lexical assert + `isWithinReal` symlink-resolved
 * check): a row that escapes the storage root is skipped with an
 * `outside_storage_root` warning — the export itself still succeeds.
 * @param ctx
 * @returns {Promise<void>}
 */
export async function exportAssetsToZip(ctx: ExportContext,): Promise<void> {
  const assets = await ctx.database
    .selectFrom("assets",)
    .selectAll()
    .where("owner_id", "=", ctx.userId,)
    .execute();

  const assetsFolder = ctx.zip.folder("assets",);
  const log = getChildLogger("export.assets",);
  const uploadDir = ctx.config?.assets?.uploadDir;

  // Fail closed: without a storage root there is no containment reference,
  // so no asset is read at all (both production callers thread the config).
  if (typeof uploadDir !== "string" || uploadDir.length === 0) {
    log?.warn("asset export skipped: storage root unavailable", {
      requestId: ctx.requestId,
      userId: ctx.userId,
      reason: "missing_storage_root",
      total: assets.length,
    },);

    ctx.counts.assets = 0;
    return;
  }

  let exported = 0;
  for (const asset of assets) {
    if (!asset.storage_path) { continue; }
    let candidate: string;
    try {
      candidate = getAssetFilePath(uploadDir, asset.storage_path,);
    } catch {
      log?.warn("skipping asset: storage path escapes the storage root", {
        assetId: asset.id,
        requestId: ctx.requestId,
        reason: OUTSIDE_STORAGE_ROOT,
      },);

      continue;
    }

    // Lexical containment passes for a symlink INSIDE the root that targets
    // bytes outside it — judge the REAL path on both sides.
    if (!isWithinReal(uploadDir, candidate,)) {
      log?.warn("skipping asset: resolved path escapes the storage root", {
        assetId: asset.id,
        requestId: ctx.requestId,
        reason: OUTSIDE_STORAGE_ROOT,
      },);

      continue;
    }

    const file = Bun.file(candidate,);
    if (!(await file.exists())) { continue; }
    const buffer = await file.arrayBuffer();
    const name = `${asset.id}-${asset.filename}`;
    assetsFolder?.file(name, buffer,);
    addChecksum(ctx.checksums, `assets/${name}`, new Uint8Array(buffer,),);

    ctx.onItem?.({
      id: asset.id,
      type: "asset",
      name: asset.filename,
      format: asset.mime_type?.split("/", 2,)[1] ?? "unknown",
      filename: name,
      checksum: ctx.checksums[`assets/${name}`] ?? "",
      size: buffer.byteLength,
      metadata: {
        mime_type: asset.mime_type,
        asset_type: asset.asset_type,
      },
    },);

    exported++;
  }

  ctx.counts.assets = exported;
}
