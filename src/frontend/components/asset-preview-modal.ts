// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset Preview Modal — Alpine data factory (TASK-001).
 * Manages the centered modal portal: ESC + backdrop dismiss, focus
 * capture/restore, body-scroll lock, avatar centering via CSS transform.
 */

import { safeResponseJson, } from "../../utils";
import { formatSize, } from "../../utils/format-size";
import { feFetch, } from "../fe-fetch";
import {
  type AssetLinkLike,
  type AssetMetadataDraft,
  type AssetReviewAction,
  initLegacyPreviewExtras,
} from "./asset-preview-extras";
import {
  cancelHostMetadata,
  invalidatePreviewExtras,
  loadPreviewExtras,
  resetPreviewExtras,
  reviewHostAction,
  saveHostMetadata,
  unlinkHostLink,
} from "./asset-preview-state";

export interface PreviewAssetLike {
  id?: string;
  filename?: string;
  name?: string;
  mime_type?: string;
  size_bytes?: number;
  width?: number;
  height?: number;
  alt_text?: string;
  visibility?: string;
  source?: string;
  tags?: string[];
  asset_type?: string;
  type?: string;
  url?: string;
  caption?: string;
  license?: string;
  attribution?: string;
  review_state?: string;
  reviewState?: string;
}

/** One owner-scoped perceptual-hash match from GET /api/v1/assets/:id/similar. */
export interface SimilarAsset {
  id: string;
  phash: string;
  distance: number;
}

export interface AssetPreviewModalState {
  isOpen: boolean;
  asset: PreviewAssetLike | null;
  metaDraft: AssetMetadataDraft;
  metaSaving: boolean;
  links: AssetLinkLike[] | null;
  linksError: string | null;
  reviewState: string | null;
  canReview: boolean;
  /** Similarity matches: null before a search, [] when none matched. */
  similar: SimilarAsset[] | null;
  similarLoading: boolean;
  similarError: string | null;
  open(asset: PreviewAssetLike, trigger?: HTMLElement | null,): void;
  close(): void;
  findSimilar(): Promise<void>;
  formatSize(bytes: number,): string;
  saveMetadata(): Promise<void>;
  cancelMetadata(): void;
  loadLinks(): Promise<void>;
  unlinkLink(entityId: string,): Promise<void>;
  reviewAction(action: AssetReviewAction,): Promise<void>;
}

// ESC dismissal lives in the partial (@keydown.escape.window) — a
// single declarative handler instead of a parallel document listener.
let restoreFocus: HTMLElement | null = null;
let savedOverflow: string | null = null;

// Monotonic id (omniSearch idiom): a slow earlier response must not open a
// stale asset after the user has clicked another one.
let previewSeq = 0;

// Same monotonic idiom for the similar-assets search: opening or closing the
// preview bumps it so a slow earlier response cannot write into a newer asset.
let similarSeq = 0;

/**
 * Open the asset preview modal with focus management.
 *
 * @param state
 * @param asset - the asset payload to display (name/tags/source from existing API).
 * @param trigger - element to restore focus to on close (typically the tile that opened it).
 */
function openImpl(state: AssetPreviewModalState, asset: PreviewAssetLike, trigger?: HTMLElement | null,): void {
  if (!asset) { return; }
  // Capture focus source BEFORE we mutate DOM so ESC can restore it.
  restoreFocus = trigger ?? (document.activeElement as HTMLElement | null);
  state.asset = asset;
  state.isOpen = true;
  // A new asset invalidates any in-flight similarity search and its results.
  similarSeq++;
  state.similar = null;
  state.similarError = null;
  state.similarLoading = false;
  resetPreviewExtras(state, asset,);
  void loadPreviewExtras(state, asset,);
  // Mirror into the global preview state so the modal's copy/download/delete
  // actions (which read globalThis.__previewAsset) act on THIS asset.
  (globalThis as { __previewAsset?: unknown }).__previewAsset = asset;
  // Body scroll lock — keeps the page from jumping behind the modal.
  if (savedOverflow === null) {
    savedOverflow = document.body.style.overflow;
  }

  document.body.style.overflow = "hidden";
  // Move focus into the modal on next paint.
  requestAnimationFrame(() => {
    const modal = document.querySelector<HTMLElement>("#asset-preview-modal",);
    const first = modal?.querySelector<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
    );

    first?.focus();
  },);
}

/**
 * Close the modal: clear payload, release scroll lock, restore focus.
 * @param state
 */
function closeImpl(state: AssetPreviewModalState,): void {
  state.isOpen = false;
  state.asset = null;
  similarSeq++;
  invalidatePreviewExtras();
  state.similar = null;
  state.similarError = null;
  state.similarLoading = false;
  resetPreviewExtras(state, null,);
  if (savedOverflow !== null) {
    document.body.style.overflow = savedOverflow;
    savedOverflow = null;
  }

  if (restoreFocus && document.contains(restoreFocus,)) {
    restoreFocus.focus();
  }

  restoreFocus = null;
}

/**
 * Asset preview modal data factory.
 * @returns {AssetPreviewModalState}
 */
export function assetPreviewModal(): AssetPreviewModalState {
  const state: AssetPreviewModalState = {
    isOpen: false,
    asset: null,
    metaDraft: { alt_text: "", license: "", attribution: "", visibility: "public", },
    metaSaving: false,
    links: null,
    linksError: null,
    reviewState: null,
    canReview: false,
    similar: null,
    similarLoading: false,
    similarError: null,
    formatSize,
    /**
     * @param {PreviewAssetLike} asset
     * @param {HTMLElement | null} trigger
     * @returns {void}
     */
    open(asset: PreviewAssetLike, trigger?: HTMLElement | null,) {
      openImpl(this, asset, trigger,);
    },
    /**
     * @returns {void}
     */
    close() {
      closeImpl(this,);
    },
    /**
     * Fetch owner-scoped perceptual matches for the open asset.
     * @returns {Promise<void>}
     */
    async findSimilar() {
      const assetId = this.asset?.id;
      if (!assetId) { return; }
      const seq = ++similarSeq;
      this.similar = null;
      this.similarError = null;
      this.similarLoading = true;
      try {
        const res = await feFetch(`/api/v1/assets/${encodeURIComponent(assetId,)}/similar`,);
        const parsed = await safeResponseJson(res,);
        if (parsed === null) { throw new Error("Malformed JSON response",); }
        if (seq !== similarSeq) { return; }
        this.similar = parsed as SimilarAsset[];
      } catch {
        if (seq !== similarSeq) { return; }
        this.similarError = t("gallery.findSimilarFailed",);
      } finally {
        if (seq === similarSeq) { this.similarLoading = false; }
      }
    },
    /**
     * Save the metadata draft via PATCH /api/v1/assets/:id.
     * @returns {Promise<void>}
     */
    async saveMetadata() {
      await saveHostMetadata(this,);
    },
    /**
     * Restore the draft from the open asset (cancel editing).
     * @returns {void}
     */
    cancelMetadata() {
      cancelHostMetadata(this,);
    },
    /**
     * (Re)fetch the open asset's links.
     * @returns {Promise<void>}
     */
    async loadLinks() {
      if (this.asset) { await loadPreviewExtras(this, this.asset,); }
    },
    /**
     * Unlink one linked entity via DELETE /assets/:id/links/:entityId.
     * @param {string} entityId
     * @returns {Promise<void>}
     */
    async unlinkLink(entityId: string,) {
      await unlinkHostLink(this, entityId,);
    },
    /**
     * Flag (any user) or approve/reject (admin.character) the open asset.
     * @param {AssetReviewAction} action
     * @returns {Promise<void>}
     */
    async reviewAction(action: AssetReviewAction,) {
      await reviewHostAction(this, action,);
    },
  };

  return state;
}

/**
 * Imperative entry point — fetches the asset payload directly and hands
 * it to the Alpine modal. Triggered by tile clicks in the gallery; the
 * legacy chat-sidebar path still goes through `window.openAssetPreview`
 * since that side keeps its own #preview-modal payload.
 * @param {string} id
 * @returns {Promise<void>}
 */
export async function openAssetPreviewById(id: string,): Promise<void> {
  const seq = ++previewSeq;
  // Inline fetch — no delegation to the legacy #preview-modal global.
  // Doing both would render two stacked overlays, which the spec
  // explicitly rejects. We fetch the asset payload ourselves, set
  // the preview URL to /raw, and hand it to the Alpine modal state.
  const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const encodedId = encodeURIComponent(id,);
  let asset: PreviewAssetLike;
  try {
    // feFetch THROWS on non-OK (and on network failures) — surface
    // those as a toast instead of leaking an unhandled rejection
    // from the tile's click handler.
    const res = await feFetch(`/api/v1/assets/${encodedId}`,);
    const parsed = await safeResponseJson(res,);
    if (parsed === null) {
      throw new Error("Malformed JSON response",);
    }

    asset = parsed as PreviewAssetLike;
  } catch {
    if (seq !== previewSeq) { return; }
    showToast("error", t("gallery.previewFailed",),);
    return;
  }

  if (seq !== previewSeq) { return; }

  asset.url = `/api/v1/assets/${encodedId}/raw`;
  const modal = document.querySelector<HTMLElement>("#asset-preview-modal",);
  if (modal && typeof Alpine !== "undefined") {
    const state = Alpine.$data(modal,) as unknown as AssetPreviewModalState | undefined;
    state?.open(asset, trigger,);
  }
}

type AssetPreviewModalFactory = typeof assetPreviewModal;
type OpenAssetPreviewById = typeof openAssetPreviewById;
declare global {
  var assetPreviewModal: AssetPreviewModalFactory;

  var openAssetPreviewById: OpenAssetPreviewById;
}

initLegacyPreviewExtras();

(globalThis as unknown as { assetPreviewModal: typeof assetPreviewModal }).assetPreviewModal = assetPreviewModal;
(globalThis as unknown as { openAssetPreviewById: typeof openAssetPreviewById }).openAssetPreviewById =
  openAssetPreviewById;
