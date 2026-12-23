// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared asset picker modal (S1) — the selection counterpart to the asset
 * preview modal. Reuses the gallery search endpoint for its grid, so the
 * picker, the gallery page and the JSON view-model stay one data path.
 */

import { jsonParseOr, } from "../alpine/json";

/** One asset chosen in the picker. */
export interface PickedAsset {
  id: string;
  filename: string;
  /** "image" | "audio" | "video" | … */
  assetType: string;
  /** `/api/v1/assets/<id>/thumb`, or null when the asset has no thumbnail. */
  thumbUrl: string | null;
  tags: string[];
}

/** Caller-supplied configuration for one picker session. */
export interface AssetPickerOptions {
  /** Restrict selectable assets; default "image". Use "other" for manifest JSON, "all" for any type. */
  accept?: "image" | "audio" | "video" | "other" | "all";
  title?: string;
  /** Initial gallery entity filter (see AssetLinkEntity). */
  entityType?: string;
  entityId?: string;
  onSelect: (asset: PickedAsset,) => void;
}

/** Alpine state backing #asset-picker-modal. */
export interface AssetPickerState {
  isOpen: boolean;
  title: string;
  accept: string;
  open(options: AssetPickerOptions,): void;
  close(): void;
  select(asset: {
    id: string;
    filename: string;
    assetType: string;
    thumbUrl?: string | null;
    /** JSON array from `data-asset-tags`; parsed with jsonParseOr. */
    tagsJson?: string;
  },): void;
}

// Focus/scroll bookkeeping mirrors the preview modal: capture the trigger
// before opening, restore it on close, lock the page behind the overlay.
let activeOptions: AssetPickerOptions | null = null;
let restoreFocus: HTMLElement | null = null;
let savedOverflow: string | null = null;

/**
 * @param options - the picker's accept/entity filters
 * @returns the gallery search URL the picker grid loads
 */
export function buildAssetPickerSearchUrl(
  options: Pick<AssetPickerOptions, "accept" | "entityType" | "entityId">,
): string {
  const params = new URLSearchParams({ select: "1", },);
  const accept = options.accept ?? "image";
  if (accept !== "all") { params.set("type", accept,); }
  if (options.entityType && options.entityId) {
    params.set("entityType", options.entityType,);
    params.set("entityId", options.entityId,);
  }

  return `/dynamic/gallery/search?${params.toString()}`;
}

/**
 * Asset picker data factory.
 * @returns {AssetPickerState}
 */
export function assetPicker(): AssetPickerState {
  return {
    isOpen: false,
    title: "",
    accept: "image",
    /**
     * @param options - selection callback plus optional filters
     * @returns {void}
     */
    open(options: AssetPickerOptions,): void {
      activeOptions = options;
      this.title = options.title ?? "Choose an asset";
      this.accept = options.accept ?? "image";
      this.isOpen = true;
      restoreFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (savedOverflow === null) { savedOverflow = document.body.style.overflow; }
      document.body.style.overflow = "hidden";
      // Seed the embedded filter bar with the same scope as the first load, so
      // every later search (which merges into this query) keeps accept/entity.
      const searchUrl = buildAssetPickerSearchUrl(options,);
      document.querySelector<HTMLElement>("#asset-picker-filter",)?.setAttribute("data-search-url", searchUrl,);
      if (typeof htmx !== "undefined") {
        htmx.ajax("GET", searchUrl, {
          target: "#asset-picker-grid",
          swap: "innerHTML",
        },);
      }

      requestAnimationFrame(() => {
        const modal = document.querySelector<HTMLElement>("#asset-picker-modal",);
        const first = modal?.querySelector<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        );

        first?.focus();
      },);
    },
    /**
     * @returns {void}
     */
    close(): void {
      this.isOpen = false;
      activeOptions = null;
      if (savedOverflow !== null) {
        document.body.style.overflow = savedOverflow;
        savedOverflow = null;
      }

      if (restoreFocus && document.contains(restoreFocus,)) { restoreFocus.focus(); }
      restoreFocus = null;
    },
    /**
     * Accept one card selection, then close. Assets whose type does not match
     * the picker's `accept` are ignored (the filter bar can widen the type).
     * @param asset - the card's data-* payload
     * @returns {void}
     */
    select(asset,): void {
      if (this.accept !== "all" && asset.assetType && asset.assetType !== this.accept) { return; }
      activeOptions?.onSelect({
        id: asset.id,
        filename: asset.filename,
        assetType: asset.assetType,
        thumbUrl: asset.thumbUrl ?? null,
        tags: jsonParseOr<string[]>(asset.tagsJson ?? "[]", [],),
      },);

      this.close();
    },
  };
}

/**
 * Imperative entry point: hand the options to the mounted Alpine modal.
 * @param options - selection callback plus optional filters
 * @returns {void}
 */
export function openAssetPicker(options: AssetPickerOptions,): void {
  const modal = document.querySelector<HTMLElement>("#asset-picker-modal",);
  if (!modal || typeof Alpine === "undefined") { return; }
  const state = Alpine.$data(modal,) as unknown as AssetPickerState | undefined;
  state?.open(options,);
}

type AssetPickerFactory = typeof assetPicker;
type OpenAssetPicker = typeof openAssetPicker;
declare global {
  var assetPicker: AssetPickerFactory;

  var openAssetPicker: OpenAssetPicker;
}

const assetPickerGlobal = globalThis as unknown as { assetPicker: typeof assetPicker };
const openAssetPickerGlobal = globalThis as unknown as { openAssetPicker: typeof openAssetPicker };
assetPickerGlobal.assetPicker = assetPicker;
openAssetPickerGlobal.openAssetPicker = openAssetPicker;
