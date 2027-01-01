// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Host-state helpers for the asset preview modal: metadata draft, link
 * list, and review state transitions over the extras transport in
 * asset-preview-extras.ts. The Alpine factory in asset-preview-modal.ts
 * keeps the public state/methods and delegates here.
 */

import {
  type AssetLinkLike,
  type AssetMetadataDraft,
  type AssetReviewAction,
  currentUserCanReview,
  deleteAssetLink,
  fetchAssetLinks,
  fetchReviewState,
  patchAssetMetadata,
  submitReviewAction,
} from "./asset-preview-extras";

/** The asset fields these helpers read/write (structural subset of the preview payload). */
export interface PreviewExtrasAsset {
  id?: string;
  alt_text?: string;
  license?: string;
  attribution?: string;
  visibility?: string;
  review_state?: string;
  reviewState?: string;
}

/** The preview-modal state slice these helpers mutate. */
export interface PreviewExtrasHost {
  asset: PreviewExtrasAsset | null;
  metaDraft: AssetMetadataDraft;
  metaSaving: boolean;
  links: AssetLinkLike[] | null;
  linksError: string | null;
  reviewState: string | null;
  canReview: boolean;
}

// Monotonic sequence (omniSearch idiom): a slow earlier response must not
// write into a newer asset's preview.
let extrasSeq = 0;

/** @param asset */
export function draftFromAsset(asset: PreviewExtrasAsset,): AssetMetadataDraft {
  return {
    alt_text: asset.alt_text ?? "",
    license: asset.license ?? "",
    attribution: asset.attribution ?? "",
    visibility: asset.visibility ?? "public",
  };
}

/** Reset draft/links/review for a freshly opened asset (or cleared on close when null). */
export function resetPreviewExtras(host: PreviewExtrasHost, asset: PreviewExtrasAsset | null,): void {
  if (asset) { host.metaDraft = draftFromAsset(asset,); }
  host.metaSaving = false;
  host.links = null;
  host.linksError = null;
  host.reviewState = asset ? asset.review_state ?? asset.reviewState ?? null : null;
  host.canReview = false;
}

/** Invalidate any in-flight extras load (modal closed). */
export function invalidatePreviewExtras(): void {
  extrasSeq++;
}

/** Fetch links + review state for the open asset, sequence-guarded. */
export async function loadPreviewExtras(host: PreviewExtrasHost, asset: PreviewExtrasAsset,): Promise<void> {
  const seq = ++extrasSeq;
  host.canReview = currentUserCanReview();
  if (!asset.id) { return; }
  try {
    host.links = await fetchAssetLinks(asset.id,);
    if (seq !== extrasSeq || host.asset?.id !== asset.id) { return; }
    host.linksError = null;
  } catch {
    if (seq === extrasSeq && host.asset?.id === asset.id) {
      host.linksError = t("gallery.linksFailed",);
    }
  }

  const review = await fetchReviewState(asset.id,);
  if (seq !== extrasSeq || host.asset?.id !== asset.id) { return; }
  if (review.state !== null) { host.reviewState = review.state; }
  host.canReview = review.canReview;
}

/** Save the host's metadata draft via PATCH and sync the open asset payload. */
export async function saveHostMetadata(host: PreviewExtrasHost,): Promise<void> {
  const asset = host.asset;
  if (!asset?.id || host.metaSaving) { return; }
  host.metaSaving = true;
  try {
    await patchAssetMetadata(asset.id, host.metaDraft,);
    asset.alt_text = host.metaDraft.alt_text;
    asset.license = host.metaDraft.license;
    asset.attribution = host.metaDraft.attribution;
    asset.visibility = host.metaDraft.visibility;
    showToast("success", t("gallery.metadataSaved",),);
  } catch {
    showToast("error", t("gallery.metadataSaveFailed",),);
  } finally {
    host.metaSaving = false;
  }
}

/** Restore the host's draft from its open asset (cancel editing). */
export function cancelHostMetadata(host: PreviewExtrasHost,): void {
  if (host.asset) { host.metaDraft = draftFromAsset(host.asset,); }
}

/** Unlink one entity from the open asset and drop it from the host list. */
export async function unlinkHostLink(host: PreviewExtrasHost, entityId: string,): Promise<void> {
  const assetId = host.asset?.id;
  if (!assetId) { return; }
  try {
    await deleteAssetLink(assetId, entityId,);
    host.links = (host.links ?? []).filter((link,) => link.entity_id !== entityId);
  } catch {
    showToast("error", t("gallery.linkUnlinkFailed",),);
  }
}

/** Flag (any user) or approve/reject (admin.character) the host's open asset. */
export async function reviewHostAction(host: PreviewExtrasHost, action: AssetReviewAction,): Promise<void> {
  const assetId = host.asset?.id;
  if (!assetId) { return; }
  try {
    const state = await submitReviewAction(assetId, action,);
    if (host.asset?.id !== assetId) { return; }
    if (state !== null) { host.reviewState = state; }
    // The server accepted a decision, so this caller is a reviewer.
    if (action !== "flag") { host.canReview = true; }
  } catch {
    showToast("error", t("gallery.reviewActionFailed",),);
  }
}
