// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset preview extras — metadata PATCH, link list/unlink, and review
 * actions shared by the Alpine preview modal (asset-preview-modal.ts)
 * and the legacy gallery preview modal (partials/gallery/preview-modal.html,
 * populated via globals below; both shells read `__previewAsset`).
 *
 * Backend contracts (no new endpoints):
 * - PATCH /api/v1/assets/:id { alt_text, license, attribution, visibility }
 * - GET /api/v1/assets/:id/links -> [{ entity_type, entity_id, label }]
 * - DELETE /api/v1/assets/:id/links/:entityId
 * - POST /api/v1/assets/:id/review/flag (any user) | approve|reject (admin.character)
 * - GET /api/v1/assets/:id/review (admin.character only; 403 = not a reviewer)
 */

import { can, } from "../../users/permissions";
import { safeResponseJson, } from "../../utils";
import { jsonBody, } from "../alpine/json";
import { feFetch, } from "../fe-fetch";

export interface AssetLinkLike {
  entity_type: string;
  entity_id: string;
  label: string | null;
}

export interface AssetMetadataDraft {
  alt_text: string;
  license: string;
  attribution: string;
  visibility: string;
}

export type AssetReviewAction = "flag" | "approve" | "reject";

interface ReviewRecordLike {
  state?: unknown;
}

/** The UI-store role (session bootstrap), or null when unavailable. */
function uiStoreRole(): string | null {
  const alpine = (globalThis as { Alpine?: { store?: (name: string,) => Record<string, unknown> | undefined } }).Alpine;
  const role = alpine?.store?.("ui",)?.userRole;
  return typeof role === "string" && role.length > 0 ? role : null;
}

/** Whether the signed-in role may approve/reject (server re-checks regardless). */
export function currentUserCanReview(): boolean {
  return can(uiStoreRole(), "admin.character",);
}

/** @param assetId */
export async function patchAssetMetadata(assetId: string, draft: AssetMetadataDraft,): Promise<void> {
  await feFetch(`/api/v1/assets/${encodeURIComponent(assetId,)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", },
    body: jsonBody({
      alt_text: draft.alt_text,
      license: draft.license,
      attribution: draft.attribution,
      visibility: draft.visibility,
    },),
  },);
}

/** @param assetId */
export async function fetchAssetLinks(assetId: string,): Promise<AssetLinkLike[]> {
  const res = await feFetch(`/api/v1/assets/${encodeURIComponent(assetId,)}/links`,);
  const parsed = await safeResponseJson(res,);
  if (parsed === null) { throw new Error("Malformed JSON response",); }
  return parsed as AssetLinkLike[];
}

/** @param assetId @param entityId - the linked entity id (the route's :linkId) */
export async function deleteAssetLink(assetId: string, entityId: string,): Promise<void> {
  await feFetch(
    `/api/v1/assets/${encodeURIComponent(assetId,)}/links/${encodeURIComponent(entityId,)}`,
    { method: "DELETE", },
  );
}

/**
 * Review state for the badge + reviewer gating. The GET is admin-only, so a
 * non-200 (403) simply means "not a reviewer here" and canReview falls back
 * to the UI-store role.
 * @param assetId
 */
export async function fetchReviewState(
  assetId: string,
): Promise<{ state: string | null; canReview: boolean }> {
  const canReview = currentUserCanReview();
  try {
    const res = await feFetch(`/api/v1/assets/${encodeURIComponent(assetId,)}/review`, { allowNon2xx: true, },);
    if (!res.ok) { return { state: null, canReview, }; }
    const parsed = await safeResponseJson(res,) as ReviewRecordLike | null;
    return { state: typeof parsed?.state === "string" ? parsed.state : null, canReview: true, };
  } catch {
    return { state: null, canReview, };
  }
}

/** @param assetId @param action */
export async function submitReviewAction(assetId: string, action: AssetReviewAction,): Promise<string | null> {
  const res = await feFetch(`/api/v1/assets/${encodeURIComponent(assetId,)}/review/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json", },
    body: jsonBody({},),
  },);

  const parsed = await safeResponseJson(res,) as ReviewRecordLike | null;
  return typeof parsed?.state === "string" ? parsed.state : null;
}

// Legacy #preview-modal wiring (partials/gallery/preview-modal.html):
// that shell is server-rendered and opened by asset-preview.ts, which sets
// globalThis.__previewAsset then adds `.open`. A class MutationObserver on
// the modal re-populates the extras per open; buttons call the globals here.

interface LegacyPreviewAsset {
  id?: string;
  alt_text?: string;
  license?: string;
  attribution?: string;
  visibility?: string;
}

function legacyAsset(): LegacyPreviewAsset | null {
  const asset = (globalThis as { __previewAsset?: unknown }).__previewAsset;
  return asset !== null && typeof asset === "object" ? asset as LegacyPreviewAsset : null;
}

function legacyField(id: string,): HTMLInputElement | HTMLSelectElement | null {
  return document.getElementById(id,) as HTMLInputElement | HTMLSelectElement | null;
}

function setLegacyReviewState(state: string | null, canReview: boolean,): void {
  const badge = document.querySelector<HTMLElement>("[data-field='review-state']",);
  if (badge) {
    badge.textContent = state && state !== "none" ? state : "";
    badge.style.display = state && state !== "none" ? "" : "none";
  }

  document.querySelectorAll<HTMLElement>("[data-review-admin]",).forEach((el,) => {
    el.style.display = canReview ? "" : "none";
  },);
}

async function populateLegacyLinks(assetId: string,): Promise<void> {
  const list = document.querySelector<HTMLElement>("[data-field='preview-links']",);
  if (!list) { return; }
  list.textContent = "";
  try {
    const links = await fetchAssetLinks(assetId,);
    if (legacyAsset()?.id !== assetId) { return; }
    for (const link of links) {
      const row = document.createElement("span",);
      row.className = "tag";
      row.textContent = `${link.entity_type}: ${link.label || link.entity_id}`;
      const btn = document.createElement("button",);
      btn.type = "button";
      btn.className = "btn btn-ghost";
      btn.textContent = "Unlink";
      btn.addEventListener("click", () => {
        void unlinkPreviewLink(link.entity_id,);
      },);

      row.append(btn,);
      list.append(row,);
    }
  } catch {
    list.textContent = t("gallery.linksFailed",);
  }
}

/** Populate the legacy modal's metadata/links/review sections for the open asset. */
async function populateLegacyPreviewExtras(): Promise<void> {
  const asset = legacyAsset();
  if (!asset?.id) { return; }
  const alt = legacyField("pm-alt-text",);
  const license = legacyField("pm-license",);
  const attribution = legacyField("pm-attribution",);
  const visibility = legacyField("pm-visibility",);
  if (alt) { alt.value = asset.alt_text ?? ""; }
  if (license) { license.value = asset.license ?? ""; }
  if (attribution) { attribution.value = asset.attribution ?? ""; }
  if (visibility && asset.visibility) { visibility.value = asset.visibility; }
  setLegacyReviewState(null, currentUserCanReview(),);
  void populateLegacyLinks(asset.id,);
  const review = await fetchReviewState(asset.id,);
  if (legacyAsset()?.id !== asset.id) { return; }
  setLegacyReviewState(review.state, review.canReview,);
}

/** Save the legacy modal's metadata inputs via the existing PATCH. */
export async function savePreviewMetadata(): Promise<void> {
  const asset = legacyAsset();
  if (!asset?.id) { return; }
  const alt = legacyField("pm-alt-text",)?.value ?? "";
  const license = legacyField("pm-license",)?.value ?? "";
  const attribution = legacyField("pm-attribution",)?.value ?? "";
  const visibility = legacyField("pm-visibility",)?.value ?? "";
  try {
    await patchAssetMetadata(asset.id, { alt_text: alt, license, attribution, visibility, },);
    asset.alt_text = alt;
    asset.license = license;
    asset.attribution = attribution;
    asset.visibility = visibility;
    showToast("success", t("gallery.metadataSaved",),);
  } catch {
    showToast("error", t("gallery.metadataSaveFailed",),);
  }
}

/** Restore the legacy modal's inputs from the open asset (cancel). */
export function cancelPreviewMetadata(): void {
  void populateLegacyPreviewExtras();
}

/** @param entityId */
export async function unlinkPreviewLink(entityId: string,): Promise<void> {
  const asset = legacyAsset();
  if (!asset?.id) { return; }
  try {
    await deleteAssetLink(asset.id, entityId,);
    await populateLegacyLinks(asset.id,);
  } catch {
    showToast("error", t("gallery.linkUnlinkFailed",),);
  }
}

/** @param action */
export async function reviewPreviewAction(action: AssetReviewAction,): Promise<void> {
  const asset = legacyAsset();
  if (!asset?.id) { return; }
  try {
    const state = await submitReviewAction(asset.id, action,);
    setLegacyReviewState(state, action !== "flag" || currentUserCanReview(),);
  } catch {
    showToast("error", t("gallery.reviewActionFailed",),);
  }
}

let legacyObserverInstalled = false;

/** Watch `#preview-modal.open` and populate extras on each legacy open. */
export function initLegacyPreviewExtras(): void {
  if (legacyObserverInstalled || typeof document === "undefined" || typeof MutationObserver === "undefined") { return; }
  legacyObserverInstalled = true;
  // The legacy shell mounts lazily (ensurePreviewModal in asset-preview.ts),
  // possibly after this module loads — observe the document, not the element.
  const root = document.body ?? document.documentElement;
  if (!root) { return; }
  new MutationObserver((mutations,) => {
    for (const mutation of mutations) {
      const target = mutation.target as HTMLElement;
      if (target.id === "preview-modal" && target.classList?.contains("open",)) {
        void populateLegacyPreviewExtras();
      }
    }
  },).observe(root, { attributes: true, attributeFilter: ["class",], childList: true, subtree: true, },);
}

declare global {
  var savePreviewMetadata: () => Promise<void>;
  var cancelPreviewMetadata: () => void;
  var unlinkPreviewLink: (entityId: string,) => Promise<void>;
  var reviewPreviewAction: (action: AssetReviewAction,) => Promise<void>;
}

Object.assign(globalThis, {
  savePreviewMetadata,
  cancelPreviewMetadata,
  unlinkPreviewLink,
  reviewPreviewAction,
},);
