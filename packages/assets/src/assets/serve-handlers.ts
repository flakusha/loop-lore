// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset serve handlers for compressed variants (thumb/compressed). Raw and
 * download live in ./serve-raw.ts (extracted to keep this file under the
 * per-module size-strict gate).
 *
 * Shared by the live router (controller.ts). A valid signed-URL token
 * replaces session auth on these paths; otherwise the actor access check
 * (`canAccessAsset`) applies.
 */
import type { Kysely, } from "kysely";
import type { Config, } from "../../../../src/config/schema";
import type { DB, } from "../../../../src/db/schema";
import { getChildLogger, } from "../../../../src/logger";
import { forbiddenResponse, notFoundResponse, } from "../../../../src/routes/http-utils";
import { isEncryptedAsset, } from "./encryption";
import { serveFile, } from "./serve-file";
import { canAccessAsset, getAsset, getAssetFilePath, getAssetShares, } from "./service";
import type { AssetRecord, } from "./service";
import { assetSigningEpoch, resolveSignedUrlSecret, type SignedUrlAction, verifyAssetUrl, } from "./signed-url";
import { resolveCompressedVariantPath, } from "./variant-path";

/** Serve-options for raw bytes and downloads (also compressed variants). */
export interface ServeRawOpts {
  database: Kysely<DB>;
  assetId: string;
  uploadDir: string;
  actorId: string | null;
  actorRole: string | null;
  /** Signed-URL auth (alternative to session) — resolved from query params. */
  signedUrlSecret?: string;
  signedUrlToken?: string;
  signedUrlExpires?: number;
  signedUrlAction?: SignedUrlAction;
}

export interface ServeCompressedOpts {
  database: Kysely<DB>;
  assetId: string;
  uploadDir: string;
  variant: string;
  actorId: string | null;
  actorRole: string | null;
  signedUrlSecret?: string;
  signedUrlToken?: string;
  signedUrlExpires?: number;
  signedUrlAction?: SignedUrlAction;
}

interface ResolvedAsset {
  asset: AssetRecord;
}

/**
 * Lazily resolve the module logger (null before logger init).
 * @returns the cached child logger, or null outside test/logger contexts
 */
function getLog() {
  return getChildLogger("assets/serve-handlers",);
}

/**
 * Load an asset after the actor-based access check (`canAccessAsset`).
 * @param database - Kysely database instance.
 * @param assetId - Asset identifier (uuid).
 * @param actorId - Requesting actor identifier.
 * @param actorRole - Requesting actor role.
 * @returns The asset on success, or a Response on failure.
 */
export async function resolveAsset(
  database: Kysely<DB>,
  assetId: string,
  actorId: string | null,
  actorRole: string | null,
): Promise<ResolvedAsset | Response> {
  const allowed = await canAccessAsset(database, assetId, actorId, actorRole,);
  if (!allowed) {
    return notFoundResponse();
  }

  const asset = await getAsset(database, assetId,);
  if (!asset) {
    return notFoundResponse("Asset not found",);
  }

  return { asset, };
}

/** Signed-URL fields shared by the serve-route opts. */
type SignedUrlAuth = Pick<
  ServeRawOpts,
  "signedUrlSecret" | "signedUrlToken" | "signedUrlExpires" | "signedUrlAction"
>;

/**
 * Extract signed-URL auth params from a serve request query string.
 * @param searchParams - Request URL query params.
 * @param action - Signed-URL action being authorized.
 * @param config - Server config (signed-URL secret).
 * @returns {} when no `sig`+`expires` params are present (→ session auth);
 * otherwise resolved opts the serve handlers verify fail-closed.
 */
export function signedUrlAuth(
  searchParams: URLSearchParams,
  action: SignedUrlAction,
  config: Config,
): SignedUrlAuth {
  const token = searchParams.get("sig",);
  const expiresRaw = searchParams.get("expires",);
  if (!token || !expiresRaw) { return {}; }
  return {
    signedUrlSecret: resolveSignedUrlSecret(config.assets.signedUrlSecret, config.auth.jwtSecret,) ?? undefined,
    signedUrlToken: token,
    signedUrlExpires: Number(expiresRaw,),
    signedUrlAction: action,
  };
}

/**
 * Resolve the actor-facing asset record for a serve request.
 * A valid signed-URL token replaces session auth: the token binds asset +
 * action + expiry + owner + authorization epoch, and is re-verified against
 * the loaded row (so a deleted, re-owned, re-scoped or re-shared asset
 * invalidates it). Otherwise the actor access check applies.
 * @param opts - Serve request fields incl. optional signed-URL auth.
 * @returns The resolved asset, or a `Response` on auth failure.
 */
export async function resolveForServe(
  opts: Pick<ServeRawOpts, "database" | "assetId" | "actorId" | "actorRole"> & SignedUrlAuth,
): Promise<ResolvedAsset | Response> {
  if (opts.signedUrlToken) {
    if (
      !opts.signedUrlSecret ||
      !opts.signedUrlAction ||
      !Number.isFinite(opts.signedUrlExpires ?? NaN,)
    ) {
      return forbiddenResponse("Invalid signed URL",);
    }

    // The owner is part of the signed payload, so the row must be loaded
    // before the signature can be checked. A missing row is collapsed into
    // the same 403 as a bad signature: returning 404 here would tell the
    // holder of a stale or forged token whether the asset still exists.
    const asset = await getAsset(opts.database, opts.assetId,);
    if (!asset) {
      return forbiddenResponse("Invalid or expired signed URL",);
    }

    // Bind the token to the authorization state it was minted under, so a
    // visibility flip or share revoke invalidates it before expiry.
    const shares = await getAssetShares(opts.database, opts.assetId,);
    const epoch = assetSigningEpoch(asset, shares.map((share,) => share.id),);
    const verifyOpts = {
      secret: opts.signedUrlSecret,
      token: opts.signedUrlToken,
      assetId: opts.assetId,
      ownerId: asset.owner_id,
      action: opts.signedUrlAction,
      expiresAt: opts.signedUrlExpires!,
    };

    let result = await verifyAssetUrl({ ...verifyOpts, epoch, },);

    if (!result.valid) {
      // Legacy minters (ivss latent URLs) bind no epoch; those tokens stay
      // owner-bound and TTL-bounded. ponytail: drop once every minter binds.
      result = await verifyAssetUrl(verifyOpts,);
    }

    if (!result.valid) {
      return forbiddenResponse("Invalid or expired signed URL",);
    }

    // Token authorizes this asset for its current owner.
    return { asset, };
  }

  return resolveAsset(opts.database, opts.assetId, opts.actorId, opts.actorRole,);
}

/**
 * Serve a compressed variant (thumb/compressed), falling back to raw.
 * @param root0
 * @param root0.database
 * @param root0.assetId
 * @param root0.uploadDir
 * @param root0.variant
 * @param root0.actorId
 * @param root0.actorRole
 * @param root0.signedUrlSecret
 * @param root0.signedUrlToken
 * @param root0.signedUrlExpires
 * @param root0.signedUrlAction
 * @returns Compressed asset bytes response.
 */
export async function handleServeCompressed({
  database,
  assetId,
  uploadDir,
  variant,
  actorId,
  actorRole,
  signedUrlSecret,
  signedUrlToken,
  signedUrlExpires,
  signedUrlAction,
}: ServeCompressedOpts,): Promise<Response> {
  const resolved = await resolveForServe({
    database,
    assetId,
    actorId,
    actorRole,
    signedUrlSecret,
    signedUrlToken,
    signedUrlExpires,
    signedUrlAction,
  },);

  if (resolved instanceof Response) { return resolved; }

  // Encrypted assets are refused on the preview path. The variant on disk is
  // either a plaintext thumbnail or ciphertext, and this endpoint never
  // receives a chat id, so it can neither decrypt nor safely expose either.
  // `/raw` is the encrypted-aware endpoint. The guard sits AFTER the access
  // check, so it cannot become an existence oracle for unauthorized callers.
  if (isEncryptedAsset(resolved.asset,)) {
    getLog()?.warn("encrypted asset preview refused", { assetId, variant, },);
    return new Response("Encrypted asset preview requires the raw endpoint", { status: 400, },);
  }

  const fullPath = resolveCompressedVariantPath({
    uploadDir,
    assetId,
    variant,
    thumbnailPath: resolved.asset.thumbnail_path,
  },);

  // Fall back to raw if no compressed variant exists
  if (!fullPath) {
    return await serveFile(getAssetFilePath(uploadDir, resolved.asset.storage_path,), resolved.asset.mime_type, {
      visibility: resolved.asset.visibility,
    },);
  }

  return await serveFile(fullPath, "image/webp", { visibility: resolved.asset.visibility, },);
}
