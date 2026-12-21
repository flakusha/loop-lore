// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset Service - query stored perceptual hashes for similar assets.
 *
 * A read-only similarity signal: results are ranked by Hamming distance and
 * never merged, deleted or used as an identity. Only values with the same
 * self-describing prefix/version are compared, so a future algorithm stays
 * distinguishable; NULL and malformed values are skipped.
 *
 * Owner-scoped: candidates are loaded for one owner only. The caller is
 * responsible for having authorized the source asset; this service never
 * crosses owner boundaries.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../../../../src/db/schema";
import { DHASH_PREFIX, } from "./phash";

/** Default maximum Hamming distance (of 64 bits) still considered similar. */
export const DEFAULT_MAX_DISTANCE = 10;

/** Default result cap. */
export const DEFAULT_SIMILAR_LIMIT = 20;

/** Knobs shared by the pure ranker and the DB query. */
export interface FindSimilarOptions {
  /** Maximum Hamming distance to include (inclusive). Default 10. */
  maxDistance?: number;
  /** Maximum results to return. Default 20. */
  limit?: number;
}

/** One similar asset, ranked. */
export interface SimilarAsset {
  id: string;
  phash: string;
  /** Hamming distance from the source hash (0 = identical bits). */
  distance: number;
}

const HEX_16 = /^[0-9a-f]{16}$/;

/**
 * Parse a stored `dhash8x8:v1:<16 lowercase hex>` value.
 * @param value - Stored hash (may be NULL from the column).
 * @returns The 64-bit value, or null for NULL/malformed/other-version values.
 */
export function parseDHash(value: string | null | undefined,): bigint | null {
  if (typeof value !== "string" || !value.startsWith(DHASH_PREFIX,)) { return null; }
  const hex = value.slice(DHASH_PREFIX.length,);
  if (!HEX_16.test(hex,)) { return null; }
  return BigInt(`0x${hex}`,);
}

/**
 * Count differing bits between two 64-bit hashes.
 * @param a - First hash.
 * @param b - Second hash.
 * @returns Hamming distance (0-64 for 64-bit inputs).
 */
export function hammingDistance(a: bigint, b: bigint,): number {
  let diff = a ^ b;
  let distance = 0;
  while (diff !== 0n) {
    distance += Number(diff & 1n,);
    diff >>= 1n;
  }

  return distance;
}

/**
 * Rank candidate hashes against a target hash.
 *
 * Skips candidates with a NULL/malformed/different-version hash, the excluded
 * id, and anything beyond `maxDistance`; sorts by distance then id and caps at
 * `limit`.
 * @param target - Source hash string.
 * @param candidates - Rows with an id and a possibly NULL stored hash.
 * @param opts - Threshold, limit and the source id to exclude from results.
 * @returns Ranked similar assets.
 */
export function rankSimilarHashes(
  target: string,
  candidates: ReadonlyArray<{ id: string; phash: string | null }>,
  opts: FindSimilarOptions & { excludeId?: string } = {},
): SimilarAsset[] {
  const targetHash = parseDHash(target,);
  const limit = opts.limit ?? DEFAULT_SIMILAR_LIMIT;
  if (targetHash === null || limit <= 0) { return []; }

  const maxDistance = opts.maxDistance ?? DEFAULT_MAX_DISTANCE;
  const similar: SimilarAsset[] = [];
  for (const candidate of candidates) {
    if (candidate.id === opts.excludeId) { continue; }
    const hash = parseDHash(candidate.phash,);
    if (hash === null) { continue; }
    const distance = hammingDistance(targetHash, hash,);
    if (distance > maxDistance) { continue; }
    similar.push({ id: candidate.id, phash: candidate.phash!, distance, },);
  }

  similar.sort((a, b,) => a.distance - b.distance || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return similar.slice(0, limit,);
}

/**
 * Find assets of the same owner with a perceptually similar hash.
 *
 * Loads every non-NULL hash of the owner in one SELECT and ranks in memory.
 * @param database - Database connection.
 * @param assetId - Source asset id (its owner scopes the search).
 * @param opts - Threshold and limit.
 * @returns Ranked similar assets (never includes the source asset).
 */
export async function findSimilarAssets(
  database: Kysely<DB>,
  assetId: string,
  opts: FindSimilarOptions = {},
): Promise<SimilarAsset[]> {
  const source = await database.selectFrom("assets",)
    .select(["id", "owner_id", "phash",],)
    .where("id", "=", assetId,)
    .executeTakeFirst();

  if (!source || parseDHash(source.phash,) === null) { return []; }

  return findSimilarForOwner(database, source.owner_id, source.phash!, { ...opts, excludeId: source.id, },);
}

/**
 * Find assets of one owner with a perceptually similar hash.
 * @param database - Database connection.
 * @param ownerId - Owner whose assets are searched (never crossed).
 * @param phash - Target hash string.
 * @param opts - Threshold, limit and an optional id to exclude.
 * @returns Ranked similar assets.
 */
export async function findSimilarForOwner(
  database: Kysely<DB>,
  ownerId: string,
  phash: string,
  opts: FindSimilarOptions & { excludeId?: string } = {},
): Promise<SimilarAsset[]> {
  // ponytail: one linear scan per query - fine while an owner's asset count is
  // small; move to a BK-tree or an int column of the 64 bits if it grows.
  const candidates = await database.selectFrom("assets",)
    .select(["id", "phash",],)
    .where("owner_id", "=", ownerId,)
    .where("phash", "is not", null,)
    .execute();

  return rankSimilarHashes(phash, candidates, opts,);
}
