// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset Service — shared types
 */
import type { Kysely, } from "kysely";
import type { ChatKey, } from "../../../../../src/crypto/chat-keys";
import type { PipelineConfig, } from "../../../../../src/crypto/pipeline";
import type {
  AssetAlphaStatus,
  AssetLinkEntity,
  AssetType as AssetTypeT,
  AssetVisibility,
  StorageBackend,
} from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import type { EmbedFn, } from "../../../../../src/rag/ingest/types";

/** */
export interface AssetRecord {
  id: string;
  owner_id: string;
  filename: string;
  mime_type: string;
  asset_type: AssetTypeT;
  size_bytes: number;
  storage_path: string;
  storage_backend: StorageBackend;
  visibility: AssetVisibility;
  width: number | null;
  height: number | null;
  duration_secs: number | null;
  alt_text: string | null;
  created_at: string;
  content_hash: string | null;
  encryption_tier: string;
  encrypted_key_id: string | null;
  alpha_status: AssetAlphaStatus;
  thumbnail_path: string | null;
  phash: string | null;
}

/** */
export interface CreateAssetInput {
  ownerId: string;
  filename: string;
  mimeType: string;
  assetType: AssetTypeT;
  sizeBytes: number;
  buffer: Buffer;
  altText?: string;
  width?: number;
  height?: number;
  encryptionTier?: string;
  chatKey?: ChatKey | null;
  keyId?: string | null;
  pipelineConfig?: PipelineConfig;
  /**
   * Pre-computed SHA-256 hex of `buffer`, used as the content-addressed key
   * and filename base. Defaults to a hash of `buffer`. Callers that already
   * hashed the bytes (or key on something other than the raw buffer) pass it
   * to avoid a second pass.
   */
  contentHash?: string;
  /**
   * Whether to reuse a pre-existing asset with identical content+owner instead
   * of inserting a new row. Defaults to true. Derivative-creating callers (edits,
   * matting, generated output) MUST pass `false`: a new iteration that happens to
   * reproduce existing bytes is still a distinct item, and collapsing it onto the
   * old row would silently inherit that row's id, visibility and share set.
   */
  dedupe?: boolean;
}

/** */
export interface AssetLinkInput {
  entityType: AssetLinkEntity;
  entityId: string;
  label?: string;
}

/** */
export interface CreateAssetOpts {
  database: Kysely<DB>;
  input: CreateAssetInput;
  uploadDir: string;
  /** Compute a perceptual hash for image uploads (opt-in, best-effort; never part of the dedup key). */
  perceptualHash?: boolean;
  /** Embedder for the asset_text RAG producer (defaults to the shared provider). */
  ragEmbed?: EmbedFn;
}

/** */
export interface DeleteAssetOpts {
  database: Kysely<DB>;
  assetId: string;
  uploadDir: string;
}

/** */
export interface UnlinkAssetOpts {
  database: Kysely<DB>;
  assetId: string;
  entityType: AssetLinkEntity;
  entityId: string;
}

/** */
export interface DeleteAssetLinkOpts {
  database: Kysely<DB>;
  assetId: string;
  /** Identifier of the link to delete — the linked entity's id (`entity_id`). */
  linkId: string;
}

/** */
export interface LinkAssetOpts {
  database: Kysely<DB>;
  assetId: string;
  link: AssetLinkInput;
}

/** */
export interface ShareRecord {
  id: string;
  asset_id: string;
  shared_with_id: string;
  shared_by_id: string;
  created_at: string;
}

/** */
export interface UpdateVisibilityOpts {
  database: Kysely<DB>;
  assetId: string;
  visibility: AssetVisibility;
  actorId: string;
}

/** */
export interface ShareAssetOpts {
  database: Kysely<DB>;
  assetId: string;
  sharedWithId: string;
  sharedById: string;
}

/** */
export interface UnshareAssetOpts {
  database: Kysely<DB>;
  assetId: string;
  sharedWithId: string;
}

/**
 * Result of creating an asset. `duplicate` is true when the same content
 * + owner was already uploaded (idempotent upload detection).
 */
export interface CreateAssetResult {
  asset: AssetRecord;
  duplicate: boolean;
}
