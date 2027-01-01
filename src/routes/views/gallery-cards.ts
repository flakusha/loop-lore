// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Gallery card markup — the one renderer for the gallery grid and the gallery
 * search. Both consume the same view-model the JSON branch serves, so a
 * field the htmx card binds cannot exist in one representation and not the
 * other.
 */

import type { AssetType, } from "../../db/enums";
import { jsonStringifyOr, } from "../../utils";
import { formatSize, } from "../../utils/format-size";
import { escapeHtml, escapeHtmlAndJsString, } from "./escape-html";
import type { GalleryFacets, GalleryGridViewModel, GallerySearchViewModel, } from "./view-models/gallery-grid";

/** Options for the shared gallery card renderer. */
export interface GalleryCardOptions {
  /** "preview" (default) opens the preview modal; "pick" dispatches `asset-picked`. */
  action?: "preview" | "pick";
}

/**
 * @param viewModel - the grid or search view-model; only `assets` is read
 * @param options - card action: preview (default) or pick
 * @returns the asset card markup, or the empty state when there are no assets
 */
export function renderGalleryCards(
  viewModel: GalleryGridViewModel | GallerySearchViewModel,
  options: GalleryCardOptions = {},
): string {
  if (viewModel.assets.length === 0) { return renderGalleryEmptyState("grid",); }
  const action = options.action ?? "preview";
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
    // Pick mode keeps every dynamic value in data-* attributes (HTML-escaped)
    // and dispatches the selection; preview mode keeps the existing call.
    const tagsJson = escapeHtml(jsonStringifyOr(a.tags, "[]",),);
    const activate = action === "pick"
      ? "$dispatch('asset-picked', { id: $el.dataset.assetId, filename: $el.dataset.assetFilename, assetType: $el.dataset.assetType, thumbUrl: $el.dataset.assetThumb || null, tagsJson: $el.dataset.assetTags || '[]' })"
      : `window.openAssetPreviewById('${idJs}')`;

    // Review state rides along only when the view-model row already carries
    // it (no backend field is added here); absent/"none" renders no badge.
    const reviewSource = a as { reviewState?: string; review_state?: string };
    const reviewState = reviewSource.reviewState ?? reviewSource.review_state ?? null;
    const reviewBadgeClass = reviewState === "approved"
      ? "badge-success"
      : reviewState === "rejected"
      ? "badge-danger"
      : "badge-warning";

    const reviewBadge = reviewState && reviewState !== "none"
      ? `<span class="review-badge ${reviewBadgeClass}" style="font-size: 11px; padding: 2px 6px; border-radius: 4px; display: inline-block" data-testid="asset-card-review-${idHtml}">${
        escapeHtml(reviewState.replace(/_/g, " ",),)
      }</span>`
      : "";

    const pickData = action === "pick"
      ? ` data-asset-id="${idHtml}" data-asset-filename="${filename}" data-asset-type="${
        escapeHtml(a.assetType,)
      }" data-asset-thumb="${escapeHtml(a.thumbUrl ?? "",)}" data-asset-tags="${tagsJson}"`
      : "";

    return `<div class="asset-card"${pickData} data-tags="${tags}" tabindex="0" role="button" x-on:click="${activate}" x-on:keydown.enter.prevent="${activate}" x-on:keydown.space.prevent="${activate}" data-testid="asset-card-${idHtml}">
      <div class="thumb${a.nsfw ? " nsfw-coverable" : ""}"${blurScope}>${thumbForAsset(a,)}${revealButton}</div>
      <div class="details">
        <span class="name">${filename}</span>
        <span class="type">${size}</span>
        ${reviewBadge}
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
      <div class="title" x-text="t('gallery.emptySearchTitle')"></div>
      <div class="description" x-text="t('gallery.emptySearchHint')"></div>
    </div>`;
  }

  return `<div class="empty-state" style="grid-column:1/-1" data-testid="gallery-empty">
      <div class="icon">📁</div>
      <div class="title" x-text="t('gallery.emptyGridTitle')"></div>
      <div class="description" x-text="t('gallery.emptyGridHint')"></div>
    </div>`;
}

/**
 * Render one facet chip per type/tag count, ordered by name.
 * @param facets - facet counts from the view-model
 * @param attribute - camel-case facet attribute (type/tag)
 * @returns escaped chip markup
 */
function renderFacetChips(facets: Record<string, number>, attribute: "type" | "tag",): string {
  return Object.entries(facets,)
    .sort(([a,], [b,],) => a.localeCompare(b,))
    .map(([name, count,],) =>
      `<span class="tag" data-facet-${attribute}="${escapeHtml(name,)}" data-facet-count="${count}">${
        escapeHtml(name,)
      } (${count})</span>`
    )
    .join("",);
}

/**
 * Render the out-of-band facet counts update for the filter bar.
 * @param facets - facet counts from the view-model
 * @returns OOB markup targeting `.filter-facets`
 */
export function renderGalleryFacetsOob(facets: GalleryFacets,): string {
  return `<div hx-swap-oob="innerHTML:.filter-facets">${renderFacetChips(facets.types, "type",)}${
    renderFacetChips(facets.tags, "tag",)
  }</div>`;
}

/**
 * Render the load-more control (mirrors `src/components/load-more.html` with
 * server-supplied data attributes). On append requests it replaces the old
 * control via OOB so exactly one control remains after each page.
 * @param viewModel - carries `hasMore`
 * @param nextPageUrl - URL for the next page (with `append=1`)
 * @param options - append marks the response as an OOB replacement
 * @returns load-more markup, or OOB removal when there is no next page
 */
export function renderGalleryLoadMore(
  viewModel: { hasMore?: boolean },
  nextPageUrl: string,
  options: { append?: boolean } = {},
): string {
  if (viewModel.hasMore !== true) {
    return options.append ? `<div hx-swap-oob="outerHTML:.load-more"></div>` : "";
  }

  const url = escapeHtml(nextPageUrl,);
  const oob = options.append ? ` hx-swap-oob="outerHTML:.load-more"` : "";
  return `<div class="load-more" data-testid="load-more" data-load-more-url="${url}" data-load-more-target="#asset-grid" data-load-more-label="Load more" data-has-more="true" x-data="{ loading: false }"${oob}>
  <button type="button" class="btn btn-secondary" style="width: 100%; justify-content: center; margin: var(--space-4) 0" x-on:click="loading = true; $nextTick(() => { const url = $el.closest(\'[data-load-more-url]\')?.dataset.loadMoreUrl; if (url) htmx.ajax(\'GET\', url, { target: $el.closest(\'[data-load-more-target]\')?.dataset.loadMoreTarget || \'#asset-grid\', swap: \'beforeend\' }); })" :disabled="loading" hx-indicator="closest .load-more .htmx-indicator">
    <span x-show="!loading" x-text="t('common.loadMore')"></span>
    <span x-show="loading" class="spinner"></span>
  </button>
  <div class="htmx-indicator" style="display: none; text-align: center; padding: var(--space-4)">
    <span class="spinner"></span>
  </div>
</div>`;
}

function isRigManifestAsset(a: { filename: string; assetType: AssetType },): boolean {
  return a.assetType === "other" && a.filename.toLowerCase().endsWith(".json",);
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
  const manifest = isRigManifestAsset(a,);
  if (!manifest && a.thumbUrl !== null) {
    // thumbUrl is provider/user-influenced and lands in a double-quoted
    // attribute: a raw `"` would close it and let `onerror=` inject. Escape
    // in attribute context like the id below.
    return `<img src="${escapeHtml(a.thumbUrl,)}" alt="${escapeHtml(a.filename,)}" loading="lazy" />`;
  }

  if (!manifest && a.assetType === "image") {
    return `<img src="/api/v1/assets/${escapeHtml(a.id,)}/thumb" alt="${escapeHtml(a.filename,)}" loading="lazy" />`;
  }

  const label = manifest ? "Rig manifest" : a.previewLabel;
  const icon = manifest ? "🦴" : a.previewIcon;
  // Icon and label come from the fixed asset-type enum; the filename is
  // attacker-controlled and must be escaped in the aria-label attribute.
  return `<div class="file-icon" role="img" aria-label="${escapeHtml(label,)}: ${
    escapeHtml(a.filename,)
  }">${icon}</div>`;
}
