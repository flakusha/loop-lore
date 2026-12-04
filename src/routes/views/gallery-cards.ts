// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Gallery card markup — the one renderer for the gallery grid and the gallery
 * search. Both consume the same view-model the JSON branch serves, so a
 * field the htmx card binds cannot exist in one representation and not the
 * other.
 */

import type { AssetType, } from "../../db/enums";
import { escapeHtml, escapeHtmlAndJsString, } from "./escape-html";
import type { GalleryGridViewModel, GallerySearchViewModel, } from "./view-models/gallery-grid";

/**
 * @param bytes
 * @returns the asset size as a short human-readable string
 */
export function formatSize(bytes: number,): string {
  if (bytes < 1024) { return `${bytes} B`; }
  if (bytes < 1_048_576) { return `${(bytes / 1024).toFixed(1,)} KB`; }
  return `${(bytes / 1_048_576).toFixed(1,)} MB`;
}

/**
 * @param viewModel - the grid or search view-model; only `assets` is read
 * @returns the asset card markup, or the empty state when there are no assets
 */
export function renderGalleryCards(viewModel: GalleryGridViewModel | GallerySearchViewModel,): string {
  if (viewModel.assets.length === 0) { return renderGalleryEmptyState("grid",); }
  const cards = viewModel.assets.map((a,) => {
    const filename = escapeHtml(a.filename,);
    const size = formatSize(a.sizeBytes,);
    const tags = escapeHtml(a.tags.join(",",),);
    // NSFW-flagged cards render behind a client-side blur: an Alpine scope per
    // thumb owns the `revealed` toggle, so a click reveals without any server
    // round-trip (permission was established before the card was served).
    const blurScope = a.nsfw
      ? ` x-data="{ revealed: false }" :class="{ 'nsfw-blur': nsfwBlurWanted() && !revealed }"`
      : "";

    const revealButton = a.nsfw
      ? `
        <button
          type="button"
          class="nsfw-reveal-btn"
          x-show="nsfwBlurWanted() && !revealed"
          x-on:click.stop="revealed = true"
          :aria-label="t('nsfw.blurReveal')"
          x-text="t('nsfw.blurReveal')"
          data-testid="nsfw-reveal-${escapeHtml(a.id,)}"
        ></button>`
      : "";

    // a.id lands in double-quoted attributes and inside single-quoted JS
    // strings embedded in Alpine x-on:* handlers: plain attrs get the
    // canonical HTML escape, the JS-string positions get the dual-context
    // helper (HTML attribute + JS string).
    const idHtml = escapeHtml(a.id,);
    const idJs = escapeHtmlAndJsString(a.id,);
    return `<div class="asset-card" data-tags="${tags}" tabindex="0" role="button" x-on:click="window.openAssetPreviewById('${idJs}')" x-on:keydown.enter.prevent="window.openAssetPreviewById('${idJs}')" x-on:keydown.space.prevent="window.openAssetPreviewById('${idJs}')" data-testid="asset-card-${idHtml}">
      <div class="thumb${a.nsfw ? " nsfw-coverable" : ""}"${blurScope}>${thumbForAsset(a,)}${revealButton}</div>
      <div class="details">
        <span class="name">${filename}</span>
        <span class="type">${size}</span>
      </div>
    </div>`;
  },);

  return cards.join("",);
}

/**
 * @param message
 * @returns the error card shown for an invalid filter combination
 */
export function renderGalleryErrorCard(message: string,): string {
  return `<div class="empty-state" style="grid-column:1/-1" data-testid="gallery-empty">
    <div class="title">${escapeHtml(message,)}</div>
  </div>`;
}

/**
 * @param variant - whose empty state to render
 * @returns the empty-state markup; the search words it differently
 */
export function renderGalleryEmptyState(variant: "grid" | "search",): string {
  if (variant === "search") {
    return `<div class="empty-state" style="grid-column:1/-1" data-testid="gallery-empty">
      <div class="icon">📁</div>
      <div class="title">No assets match your search</div>
      <div class="description">Try different search terms.</div>
    </div>`;
  }

  return `<div class="empty-state" style="grid-column:1/-1" data-testid="gallery-empty">
      <div class="icon">📁</div>
      <div class="title">No assets found</div>
      <div class="description">Upload images, audio, or video to get started.</div>
    </div>`;
}

/**
 * @param a - the view-model asset row
 * @returns the thumbnail markup: an `<img>` for images, an icon otherwise
 */
function thumbForAsset(a: {
  id: string;
  filename: string;
  assetType: AssetType;
  thumbUrl: string | null;
  previewIcon: string;
  previewLabel: string;
},): string {
  if (a.thumbUrl !== null) {
    // thumbUrl is provider/user-influenced and lands in a double-quoted
    // attribute: a raw `"` would close it and let `onerror=` inject. Escape
    // in attribute context like the id below.
    return `<img src="${escapeHtml(a.thumbUrl,)}" alt="${escapeHtml(a.filename,)}" loading="lazy" />`;
  }

  if (a.assetType === "image") {
    return `<img src="/api/v1/assets/${escapeHtml(a.id,)}/thumb" alt="${escapeHtml(a.filename,)}" loading="lazy" />`;
  }

  // Icon and label come from the fixed asset-type enum; the filename is
  // attacker-controlled and must be escaped in the aria-label attribute.
  return `<div class="file-icon" role="img" aria-label="${escapeHtml(a.previewLabel,)}: ${
    escapeHtml(a.filename,)
  }">${a.previewIcon}</div>`;
}
