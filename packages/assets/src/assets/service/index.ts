// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset Service
 *
 * Core CRUD operations for the polymorphic asset system.
 * Barrel: re-exports the public API from domain modules (flat function bank).
 */
export {
  resolveAssetOwnerId,
} from "./asset-owner";
export {
  createAsset,
} from "./create";
export {
  deleteAsset,
} from "./delete";
export {
  detectAssetType,
  mimeFromBytes,
  mimeFromExtension,
} from "./detect";
export {
  DOWNLOAD_NAMING_MODES,
  downloadFileName,
  normalizeNamingMode,
} from "./download-naming";
export type { DownloadNaming, } from "./download-naming";
export {
  getDownloadNaming,
  setDownloadNaming,
} from "./download-preferences";
export {
  getAssetFilePath,
} from "./file-system";
export {
  deleteAssetLink,
  getAssetLinks,
  linkAsset,
  unlinkAsset,
} from "./links";
export {
  nsfwFlaggedAssetIds,
} from "./nsfw-flag";
export {
  persistGeneratedImages,
} from "./persist-generated";
export type {
  PersistedGeneratedImage,
  PersistGeneratedImagesOpts,
} from "./persist-generated";
export {
  canAccessAsset,
  getAsset,
  getAssetData,
  getOwnedAsset,
  isAssetEncrypted,
  listAssets,
} from "./read";
export {
  decideAsset,
  flagAsset,
  getAssetReview,
  listFlaggedAssets,
} from "./reviews";
export type { AssetReviewRecord, ReviewState, } from "./reviews";
export {
  getAssetShares,
  shareAsset,
  ShareTargetNotFoundError,
  unshareAsset,
  updateAssetMetadata,
  updateAssetVisibility,
} from "./shares";
export {
  validateFileSize,
  validateMimeType,
} from "./validate";

export {
  getAssetTransform,
  resolveAssetTransform,
  SEED_FOCAL_POINT,
  seedBaseTransform,
  upsertAssetTransform,
} from "./transforms";

export type {
  AssetLinkInput,
  AssetRecord,
  CreateAssetInput,
  CreateAssetOpts,
  CreateAssetResult,
  DeleteAssetLinkOpts,
  DeleteAssetOpts,
  LinkAssetOpts,
  ShareAssetOpts,
  ShareRecord,
  UnlinkAssetOpts,
  UnshareAssetOpts,
  UpdateVisibilityOpts,
} from "./types";

export {
  DEFAULT_MAX_DISTANCE,
  DEFAULT_SIMILAR_LIMIT,
  findSimilarAssets,
  findSimilarForOwner,
  hammingDistance,
  parseDHash,
  rankSimilarHashes,
} from "./find-similar";
export type { FindSimilarOptions, SimilarAsset, } from "./find-similar";

export {
  backfillPerceptualHashes,
  DEFAULT_PHASH_BACKFILL_BATCH_SIZE,
} from "./phash-backfill";
export type {
  PhashBackfillOptions,
  PhashBackfillSkips,
  PhashBackfillSummary,
} from "./phash-backfill";

export {
  evictAssetsOverQuota,
  hasLiveLink,
  pruneOrphanAssets,
  setAssetArchived,
} from "./lifecycle";
export type {
  AssetLifecycleSweepOpts,
  AssetLifecycleSweepResult,
} from "./lifecycle";
