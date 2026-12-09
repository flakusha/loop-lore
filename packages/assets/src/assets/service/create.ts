// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 360
// Cohesive create path: encryption, storage, dedupe fallback (including the
// in-process local-copy cache), and backup all share one transaction-shaped
// flow; splitting it would scatter the invariants.

/**
 * Asset Service — create asset
 */
import type { AnyColumn, } from "kysely";
import { encryptAssetBlob, } from "../../../../../src/crypto/asset-encryption";
import { AssetVisibility, StorageBackend, } from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import { scheduleAssetUploadBackup, } from "../../../../../src/resource/backup-scheduler";
import { uid, } from "../../../../../src/utils";
import { isEncryptedAsset, } from "../encryption";
import { extractImageMetadata, } from "../metadata";
import { initialAlphaStatus, } from "./alpha-status";
import { deleteFile, isStoragePathInUploadDir, storeFile, } from "./file-system";
import { writeThumbnail, } from "./thumbnail";
import { seedBaseTransform, } from "./transforms";
import type { AssetRecord, CreateAssetOpts, CreateAssetResult, } from "./types";

/**
 * Local copies stored for a dedupe key held by a foreign row, keyed by owner,
 * content hash, tier and key id. A local copy carries a NULL content hash, so
 * neither unique dedupe index can reject a second caller; later callers reuse
 * the cached row while it still exists instead of storing a duplicate.
 */
const localCopies = new Map<string, Promise<AssetRecord>>();

/** Cap for {@link localCopies}; eviction merely forgets a reusable row. */
const LOCAL_COPIES_MAX = 256;

/**
 * SHA-256 hex digest of a buffer — the asset content-addressing key.
 * @param buffer - raw asset bytes
 * @returns 64-char lowercase hex digest
 */
export function hashBuffer(buffer: Buffer,): string {
  const hasher = new Bun.CryptoHasher("sha256",);
  hasher.update(buffer,);
  return hasher.digest("hex",);
}

/**
 * @param root0
 * @param root0.database
 * @param root0.input
 * @param root0.uploadDir
 * @returns Promise<unknown>
 * @throws {Error} when a non-public encryption tier lacks chat key material, or the row insert fails
 */
export async function createAsset({ database, input, uploadDir, }: CreateAssetOpts,): Promise<CreateAssetResult> {
  // Content hash for idempotent upload detection. Callers that already hashed
  // the bytes (persist-generated keys the on-disk filename on it) pass it in
  // rather than pay a second full-buffer pass.
  const contentHash = input.contentHash ?? hashBuffer(input.buffer,);

  // `dedupe: false` opts out of idempotency entirely. Persisting the hash would
  // put the row inside the uq_assets_owner_content_* partial indexes and make a
  // re-run of a generated asset collide with its own earlier output
  // (persist-generated.ts), so an opted-out call stores NULL and the partial
  // predicate leaves it alone. A NULL hash is the opt-out, not an edge case.
  const dedupe = input.dedupe !== false;
  const dedupeKey = dedupe ? contentHash : null;

  const id = uid();

  // Determine encryption tier (default: public)
  const encryptionTier = input.encryptionTier ?? "public";

  // Hard-quota gate at the write seam. Off by default: with no
  // `instance_storage_budgets` row this returns after one query and nothing
  // below changes. Placed BEFORE the store so a refused write leaves no file.
  const { assertStorageWriteAllowed, } = await import("../../../../../src/federation/storage-quota");
  await assertStorageWriteAllowed({
    database,
    uploadDir,
    incomingBytes: input.sizeBytes,
    assetType: input.assetType,
  },);

  // Encrypt blob if needed. A non-public tier without key material is a
  // caller bug, not a reason to store the bytes in the clear: fail closed
  // before anything touches disk.
  let storageBuffer = input.buffer;
  let encryptedKeyId: string | null = null;

  if (encryptionTier !== "public") {
    if (!input.chatKey || !input.keyId || !input.pipelineConfig) {
      throw new Error(`Refusing to store a ${encryptionTier} asset without chat key material`,);
    }

    // assetId must exist by this point — uid() generated above
    const result = await encryptAssetBlob(
      input.buffer,
      input.chatKey,
      input.keyId,
      id,
      input.pipelineConfig,
      encryptionTier,
    );

    if (!result.encrypted) {
      throw new Error(`Encryption produced no ciphertext for a ${encryptionTier} asset`,);
    }

    storageBuffer = result.data;
    encryptedKeyId = result.keyId;
  }

  const storagePath = storeFile(uploadDir, id, input.filename, storageBuffer,);

  // Extract image metadata from original buffer (before encryption)
  let width = input.width ?? null;
  let height = input.height ?? null;
  let altText = input.altText ?? null;
  let alphaStatus: AssetRecord["alpha_status"] = "unknown";
  if (input.mimeType.startsWith("image/",)) {
    const meta = extractImageMetadata(input.buffer,);
    if (width === null && meta.width > 0) { width = meta.width; }
    if (height === null && meta.height > 0) { height = meta.height; }
    if (altText === null && meta.caption) { altText = meta.caption; }
    alphaStatus = initialAlphaStatus(input.mimeType, meta.hasAlpha,);
  }

  // Sanitize alt_text: strip HTML tags, limit length
  if (altText) {
    altText = altText.replaceAll(/<[^>]*>/g, "",).trim().slice(0, 500,);
  }

  // Generate 256px WebP thumbnail for image assets. Best-effort: a sharp
  // decode/encode failure leaves thumbnail_path null, and the serve path
  // falls back to the raw bytes (no request breakage).
  //
  // An encrypted asset gets NO thumbnail: the thumbnail is rendered from the
  // plaintext image and written unencrypted, so a thumbnail on disk would be
  // a plaintext derivative of a secret image. The serve path refuses previews
  // for encrypted assets anyway, so skipping the file costs nothing.
  let thumbnailPath: string | null = null;
  const encrypted = isEncryptedAsset({ encryption_tier: encryptionTier, encrypted_key_id: encryptedKeyId, },);
  if (input.mimeType.startsWith("image/",) && !encrypted) {
    thumbnailPath = await writeThumbnail(uploadDir, id, input.buffer,);
  }

  let asset: AssetRecord = {
    id,
    owner_id: input.ownerId,
    filename: input.filename,
    mime_type: input.mimeType,
    asset_type: input.assetType,
    size_bytes: input.sizeBytes,
    storage_path: storagePath,
    storage_backend: StorageBackend.Local,
    visibility: AssetVisibility.Private,
    width,
    height,
    duration_secs: null,
    alt_text: altText,
    created_at: new Date().toISOString(),
    content_hash: dedupeKey,
    encryption_tier: encryptionTier,
    encrypted_key_id: encryptedKeyId,
    alpha_status: alphaStatus,
    thumbnail_path: thumbnailPath,
  };

  const values = {
    id: asset.id,
    owner_id: asset.owner_id,
    filename: asset.filename,
    mime_type: asset.mime_type,
    asset_type: asset.asset_type,
    size_bytes: asset.size_bytes,
    storage_path: asset.storage_path,
    storage_backend: asset.storage_backend,
    visibility: asset.visibility,
    width: asset.width,
    height: asset.height,
    duration_secs: asset.duration_secs,
    alt_text: asset.alt_text,
    encryption_tier: asset.encryption_tier,
    encrypted_key_id: asset.encrypted_key_id,
    alpha_status: asset.alpha_status,
    content_hash: dedupeKey,
    thumbnail_path: asset.thumbnail_path,
  };

  // The INSERT is the arbiter. A pre-read followed by an insert is a
  // check-then-act race: two concurrent calls with identical bytes both read
  // null and both insert. The unique indexes added by 028 let the database
  // reject the loser instead, so exactly one row survives no matter how the
  // calls interleave.
  //
  // The conflict target must repeat the partial-index predicate. SQLite refuses
  // to bind a plain `ON CONFLICT (cols)` to a partial index ("ON CONFLICT clause
  // does not match any PRIMARY KEY or UNIQUE constraint"), so the WHERE is part
  // of the conflict target, not a filter on the statement. The two indexes are
  // mutually exclusive on encrypted_key_id (IS NOT NULL vs IS NULL), so the
  // matching one is selected here rather than left to SQLite to infer.
  // One branch decides the key shape, and BOTH the conflict target and the
  // loser re-read below consume it. A re-read filtered more loosely than the
  // conflict target is a bug: when one owner holds the same bytes at two tiers,
  // an unfiltered re-read can return the other tier's row, handing the caller
  // a foreign-tier asset id whose storage_path it just deleted from disk.
  const dedupeKeyColumns: ReadonlyArray<AnyColumn<DB, "assets">> = encryptedKeyId === null
    ? ["owner_id", "content_hash", "encryption_tier",]
    : ["owner_id", "content_hash", "encryption_tier", "encrypted_key_id",];

  const insert = dedupe
    ? database
      .insertInto("assets",)
      .values(values,)
      .onConflict((oc,) =>
        oc
          .columns(dedupeKeyColumns,)
          .where("content_hash", "is not", null,)
          .where("encrypted_key_id", encryptedKeyId === null ? "is" : "is not", null,)
          .doNothing()
      )
      .execute()
    : database.insertInto("assets",).values(values,).execute();

  const result = await insert.catch((error: unknown,) => {
    // The row never committed: the bytes and thumbnail written above are
    // unreferenced, so drop them before surfacing the failure.
    if (thumbnailPath !== null) { deleteFile(uploadDir, thumbnailPath,); }
    deleteFile(uploadDir, storagePath,);
    throw error;
  },);

  // Nothing written: another caller won the race and committed the same bytes.
  // Hand back the winner's asset so the caller links the real id, and drop the
  // bytes this call already wrote — storage_path is keyed by our own uid, so
  // nothing references them. The thumbnail lives under the same id-scoped
  // layout and goes with them.
  let reusedLocalCopy = false;
  if (result.length > 0 && Number(result[0]!.numInsertedOrUpdatedRows,) === 0) {
    // Re-read on the SAME key as the conflict target. Filtering more loosely
    // here is a real bug: when one owner holds identical bytes at two tiers, an
    // unfiltered re-read returns the other tier's row, handing the caller a
    // foreign-tier asset id whose storage_path this call just deleted. The
    // branch mirrors the conflict target's, including `is null` for the public
    // path where `= NULL` would never match.
    const base = database
      .selectFrom("assets",)
      .select([
        "id",
        "filename",
        "mime_type",
        "asset_type",
        "size_bytes",
        "storage_backend",
        "alt_text",
        "visibility",
        "created_at",
        "content_hash",
        "encryption_tier",
        "encrypted_key_id",
        "storage_path",
        "width",
        "height",
        "duration_secs",
        "alpha_status",
        "owner_id",
        "thumbnail_path",
      ],)
      .where("content_hash", "=", contentHash,)
      .where("owner_id", "=", input.ownerId,)
      .where("encryption_tier", "=", encryptionTier,);

    const existing = await (encryptedKeyId === null
      ? base.where("encrypted_key_id", "is", null,)
      : base.where("encrypted_key_id", "=", encryptedKeyId,)).executeTakeFirst();

    if (existing && isStoragePathInUploadDir(uploadDir, existing.storage_path,)) {
      // In scope: hand back the winner and drop the bytes this call already
      // wrote — storage_path is keyed by our own uid, so nothing references
      // them. The thumbnail lives under the same id-scoped layout and goes
      // with them.
      if (thumbnailPath !== null) { deleteFile(uploadDir, thumbnailPath,); }
      deleteFile(uploadDir, storagePath,);

      // Backup scheduling on the dedupe-hit path too: the upload resolved
      // to an existing row, still a completed upload. Failure-safe.
      // Payload carries assetId + contentHash (resolve keys) plus the row
      // ref; quota forwards from the owner's active endpoint (fail-open).
      let quota: { storageQuotaBytes?: number } = {};
      try {
        const { listStorageResources, } = await import("../../../../../src/resource/external-storage");
        const stores = await listStorageResources(database, input.ownerId,);
        const active = stores.find((s,) => s.status === "active");
        if (active && active.storageQuotaBytes > 0) { quota = { storageQuotaBytes: active.storageQuotaBytes, }; }
      } catch { /* fail-open: schedule without a quota ceiling */ }

      await scheduleAssetUploadBackup(database, {
        ownerId: input.ownerId,
        assetId: existing.id,
        contentHash,
        storagePath: existing.storage_path,
        mimeType: existing.mime_type,
        filename: existing.filename,
        sizeBytes: existing.size_bytes,
        ...quota,
      },);

      return {
        asset: {
          id: existing.id,
          owner_id: existing.owner_id,
          filename: existing.filename,
          mime_type: existing.mime_type,
          asset_type: existing.asset_type,
          size_bytes: existing.size_bytes,
          storage_path: existing.storage_path,
          storage_backend: existing.storage_backend,
          visibility: existing.visibility,
          width: existing.width,
          height: existing.height,
          duration_secs: existing.duration_secs,
          alt_text: existing.alt_text,
          created_at: existing.created_at,
          content_hash: existing.content_hash,
          encryption_tier: existing.encryption_tier,
          encrypted_key_id: existing.encrypted_key_id,
          alpha_status: existing.alpha_status,
          thumbnail_path: existing.thumbnail_path,
        },
        duplicate: true,
      };
    }

    // The dedup key is held by another row, so our own row was not written.
    // If that row's bytes live outside this instance's upload dir (another
    // instance wrote it, or an older install left an absolute path), it must
    // not be handed back: the caller would link a file this instance does not
    // own. Keep the local bytes and store the local copy instead — under a
    // NULL content_hash, the dedupe opt-out, because the dedup key is already
    // taken by that other row. The call then falls through to the normal path
    // below, which reports the local asset as a fresh upload.
    // console, not the app logger: this path can run before logging is
    // initialized, and the operator needs to see the silent dedupe opt-out.
    // eslint-disable-next-line no-console
    console.warn(
      `asset dedupe key held by foreign row; storing local copy without content hash (owner=${input.ownerId} contentHash=${contentHash})`,
    );

    // NULL hashes escape both unique indexes, so the database cannot reject a
    // second caller that reaches this branch: each would store its own copy of
    // the same bytes under its own id. One local copy per dedupe identity is
    // shared through the module-level cache instead - the first caller stores
    // the row, later callers reuse it while the row exists - and every caller
    // that loses drops the files it wrote.
    // ponytail: in-process only; another OS process sharing the database can
    // still store its own local copy for the same bytes.
    const localCopyKey = [input.ownerId, contentHash, encryptionTier, encryptedKeyId ?? "",].join("\0",);
    for (;;) {
      let localCopy = localCopies.get(localCopyKey,);
      const ownsLocalCopy = localCopy === undefined;
      if (localCopy === undefined) {
        localCopy = (async (): Promise<AssetRecord> => {
          await database.insertInto("assets",).values({ ...values, content_hash: null, },).execute();
          // The row carries no hash (the key is taken). Keep the returned
          // record and the backup resolve key consistent with the row: a
          // restore keyed on the foreign hash could otherwise resolve to the
          // foreign asset.
          asset.content_hash = null;
          return asset;
        })();
        localCopies.set(localCopyKey, localCopy,);
        if (localCopies.size > LOCAL_COPIES_MAX) {
          const oldest = localCopies.keys().next().value;
          if (oldest !== undefined) { localCopies.delete(oldest,); }
        }
      }

      try {
        const stored = await localCopy;
        if (ownsLocalCopy) { break; }
        const stillStored = await database
          .selectFrom("assets",)
          .select("id",)
          .where("id", "=", stored.id,)
          .executeTakeFirst();
        if (stillStored) {
          // The row is already on disk under the winner id: drop the bytes
          // written by this call and hand back the shared record.
          if (thumbnailPath !== null) { deleteFile(uploadDir, thumbnailPath,); }
          deleteFile(uploadDir, storagePath,);
          asset = stored;
          reusedLocalCopy = true;
          break;
        }
        // The cached row was deleted: forget it and store our own copy.
        localCopies.delete(localCopyKey,);
      } catch (error: unknown) {
        if (localCopies.get(localCopyKey,) === localCopy) {
          localCopies.delete(localCopyKey,);
        }
        // The row never committed: the bytes and thumbnail written above are
        // unreferenced, so drop them before surfacing the failure.
        if (thumbnailPath !== null) { deleteFile(uploadDir, thumbnailPath,); }
        deleteFile(uploadDir, storagePath,);
        throw error;
      }
    }
  }

  if (!reusedLocalCopy && input.mimeType.startsWith("image/",)) {
    await seedBaseTransform(database, id,);
  }

  // Backup scheduling: asset-upload snapshot after the row commits, keyed on
  // the dedupe hash. Failure-safe: logs and skips, never throws into upload.
  // Quota forwards from the owner's active endpoint (fail-open).
  let freshQuota: { storageQuotaBytes?: number } = {};
  try {
    const { listStorageResources, } = await import("../../../../../src/resource/external-storage");
    const stores = await listStorageResources(database, input.ownerId,);
    const active = stores.find((s,) => s.status === "active");
    if (active && active.storageQuotaBytes > 0) { freshQuota = { storageQuotaBytes: active.storageQuotaBytes, }; }
  } catch { /* fail-open: schedule without a quota ceiling */ }

  await scheduleAssetUploadBackup(database, {
    ownerId: input.ownerId,
    assetId: asset.id,
    contentHash: asset.content_hash ?? undefined,
    storagePath: asset.storage_path,
    mimeType: asset.mime_type,
    filename: asset.filename,
    sizeBytes: asset.size_bytes,
    ...freshQuota,
  },);

  return { asset, duplicate: reusedLocalCopy, };
}
