// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-asset avatar focal metadata for chat-bubble and avatar-circle surfaces.
 *
 * Reads ONLY an explicit context row (`explicit=1`): the transform GET
 * otherwise falls back to the seeded `default` row, which would shift every
 * avatar to the seed point even when nobody positioned it.
 */
import { clamp, safeResponseJson, } from "../utils";
import { feFetch, } from "./fe-fetch";
import { anchorFromTransform, type SpriteAnchor, type SpriteTransformRow, } from "./vn/sprite-anchor";

/** Fetch one explicit transform row for an asset id (injected for tests). */
export type FetchFocalRow = (assetId: string,) => Promise<SpriteTransformRow | null>;

/**
 * Clamp a row's focal point into 0..1.
 * @param row - Explicit transform row, or null when none exists.
 * @returns Clamped anchor, or null when the row carries no focal point.
 */
export function focalFromExplicitRow(row: SpriteTransformRow | null | undefined,): SpriteAnchor | null {
  const anchor = anchorFromTransform(row,);
  if (!anchor) { return null; }
  return { x: clamp(anchor.x, 0, 1,), y: clamp(anchor.y, 0, 1,), };
}

/**
 * Row fetcher for one context that never accepts the default-row fallback.
 * @param context - Transform context (`chat_bubble`, `avatar_circle`, …).
 * @returns Fetcher resolving the explicit row, or null when unset/unreachable.
 */
export function makeExplicitRowFetcher(context: string,): FetchFocalRow {
  return async (assetId: string,) => {
    const res = await feFetch(
      `/api/v1/assets/${encodeURIComponent(assetId,)}/transform?context=${encodeURIComponent(context,)}&explicit=1`,
      { signal: AbortSignal.timeout(5_000,), },
    ).catch(() => null);

    if (!res?.ok) { return null; }
    const parsedJson: unknown = await safeResponseJson(res,);
    if (parsedJson === null) { throw new Error("Malformed JSON response",); }
    return parsedJson as SpriteTransformRow;
  };
}

/**
 * Memoized focal loader: one fetch per asset id, failures cached as null.
 * @param fetchRow - Explicit-row fetcher.
 * @returns Memoized loader resolving clamped anchors per asset id.
 */
export function createFocalLoader(
  fetchRow: FetchFocalRow,
): (assetId: string,) => Promise<SpriteAnchor | null> {
  const cache = new Map<string, Promise<SpriteAnchor | null>>();
  return (assetId: string,) => {
    let pending = cache.get(assetId,);
    if (!pending) {
      pending = fetchRow(assetId,).then(focalFromExplicitRow,).catch(() => null);
      cache.set(assetId, pending,);
    }

    return pending;
  };
}

/**
 * CSS `object-position` value for an anchor.
 * @param anchor - Anchor point, or null when nothing is set.
 * @returns "X% Y%", or "" for the browser default.
 */
export function focalObjectPosition(anchor: SpriteAnchor | null,): string {
  return anchor ? `${anchor.x * 100}% ${anchor.y * 100}%` : "";
}

/** Shared avatar_circle loader for thumbnail grids (memoized per asset). */
const avatarCircleFocal = createFocalLoader(makeExplicitRowFetcher("avatar_circle",),);

/**
 * Alpine-friendly avatar_circle object-position for one asset id.
 *
 * Returns "" until the explicit row resolves (today's rendering), then the
 * cached `objectPosition` value. `known` is the component's reactive cache;
 * `commit` writes the updated map back so Alpine sees the change.
 * @param assetId - Asset id (empty/null yields "").
 * @param known - Component-local style cache.
 * @param commit - Applies a single-entry updater to the component cache.
 * @returns The cached "X% Y%" string, or "" while pending/unset.
 */
export function avatarCircleObjectPosition(
  assetId: string | null | undefined,
  known: Record<string, string>,
  commit: (update: (prev: Record<string, string>,) => Record<string, string>,) => void,
): string {
  if (!assetId) { return ""; }
  const cached = known[assetId];
  if (cached !== undefined) { return cached; }
  void avatarCircleFocal(assetId,).then((anchor,) => {
    // Merge at commit time: concurrent resolutions must not drop each other.
    commit((prev,) => ({ ...prev, [assetId]: focalObjectPosition(anchor,), }));
  },);

  return "";
}
