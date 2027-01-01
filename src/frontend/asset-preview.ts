// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Globally-available asset preview: modal mounting, media rendering, and the
 * copy-url / download / delete actions the preview modals reference.
 *
 * This is the SINGLE implementation of `openAssetPreview` (plus its action
 * helpers). It ships in the core bundle (alpine-init.ts) so every page —
 * gallery, chat panel, world detail — gets identical behavior. Do not
 * re-define these globals elsewhere.
 */

import { safeFetch, safeResponseJson, } from "../utils";
import { formatSize, } from "../utils/format-size";
import { mountPreviewAnchorEditor, } from "./asset-preview-anchor";
import { renderTagsPanel, } from "./asset-preview-tags";
import { feFetch, } from "./fe-fetch";
import { escapeHtml, } from "./html-escape";
import { previewEscapeState, } from "./preview-escape";

/** Module-singleton Escape/focus state; host document bound per open. */
const escapeState = previewEscapeState();

/**
 * Monotonic open guard: the modal, its media body and its tag panel are
 * singletons, so a slow earlier open must never paint over the asset the
 * user opened last.
 */
let previewSeq = 0;

interface PreviewAsset {
  id: string;
  filename?: string;
  mime_type?: string;
  size_bytes?: number;
  asset_type?: string;
}

declare global {
  var __previewAsset: PreviewAsset | null | undefined;
}

/**
 * Lazily mount the preview modal into `#modal-container`.
 * @returns the modal element, or null when unavailable
 */
async function ensurePreviewModal(): Promise<HTMLElement | null> {
  const existing = document.querySelector<HTMLElement>("#preview-modal",);
  if (existing) { return existing; }
  const container = document.querySelector("#modal-container",);
  if (!container) { return null; }
  const result = await safeFetch<string>("/partials/gallery/preview-modal", { parseJson: false, redirect: "follow", },);
  if (!result.ok) { return null; }
  // Same-origin static partial (src/partials/gallery/preview-modal.html): the chat SANITIZE_CONFIG allowlist would strip the modal controls, so a type gate (not a sanitizer) is the correct guard here — no `as` cast.
  if (typeof result.data !== "string") { return null; }
  // eslint-disable-next-line no-restricted-syntax -- allowlisted: same-origin static partial (partials/gallery/preview-modal.html); SANITIZE_CONFIG would strip modal controls, so the typeof type-gate above (not a sanitizer) is the guard
  container.innerHTML = result.data;
  if (globalThis.Alpine) {
    (globalThis.Alpine as { initTree(el: HTMLElement,): void }).initTree(container as HTMLElement,);
  }

  return document.querySelector<HTMLElement>("#preview-modal",);
}

/**
 * Request a signed, time-limited URL for an asset serve action so
 * <img>/<audio>/<video> elements work without a fresh authenticated session.
 * @param assetId
 * @param action
 * @returns The absolute signed URL, or null when generation/access is denied.
 */
async function requestSignedUrl(assetId: string, action: string,): Promise<string | null> {
  try {
    const res = await feFetch(
      `/api/v1/assets/${encodeURIComponent(assetId,)}/signed-url/${encodeURIComponent(action,)}`,
      { method: "POST", },
    );

    if (!res.ok) { return null; }
    const data = await safeResponseJson(res,) as any;
    if (data === null) { throw new Error("Malformed JSON response",); }
    return typeof data?.url === "string" ? `${location.origin}${data.url}` : null;
  } catch {
    return null;
  }
}

/**
 * @param body
 * @param a
 */
async function renderPreviewBody(
  body: HTMLElement,
  a: PreviewAsset,
  seq: number,
): Promise<void> {
  let mediaSrc = `/api/v1/assets/${encodeURIComponent(a.id,)}/raw`;
  if (a.asset_type && ["image", "audio", "video",].includes(a.asset_type,)) {
    mediaSrc = (await requestSignedUrl(a.id, "raw",)) ?? mediaSrc;
  }

  if (seq !== previewSeq) { return; }

  switch (a.asset_type) {
    case "image": {
      // eslint-disable-next-line no-restricted-syntax -- mediaSrc and filename escapeHtml-d; only static img markup otherwise
      body.innerHTML = `<img src="${escapeHtml(mediaSrc,)}" alt="${
        escapeHtml(a.filename ?? "",)
      }" style="width:100%;max-height:70vh;object-fit:contain;display:block" />`;

      mountPreviewAnchorEditor(body, a.id,);
      break;
    }

    case "audio": {
      // eslint-disable-next-line no-restricted-syntax -- mediaSrc escapeHtml-d; only static audio markup otherwise
      body.innerHTML = `<audio controls style="width:100%;padding:var(--space-6)"><source src="${
        escapeHtml(mediaSrc,)
      }" /></audio>`;

      break;
    }

    case "video": {
      // eslint-disable-next-line no-restricted-syntax -- mediaSrc escapeHtml-d; only static video markup otherwise
      body.innerHTML =
        `<video controls style="width:100%;max-height:70vh;object-fit:contain;display:block"><source src="${
          escapeHtml(mediaSrc,)
        }" /></video>`;

      break;
    }

    default: {
      // eslint-disable-next-line no-restricted-syntax -- static literal, no interpolation
      body.innerHTML =
        `<div style="padding:var(--space-6);text-align:center"><div class="file-icon" style="font-size:48px">📄</div></div>`;
    }
  }
}

/**
 * @param {string} id
 * @returns {Promise<void>}
 */
export async function openAssetPreview(id: string,): Promise<void> {
  const seq = ++previewSeq;
  try {
    const res = await feFetch(`/api/v1/assets/${encodeURIComponent(id,)}`,);
    if (!res.ok) { return; }
    const parsed = await safeResponseJson(res,) as any;
    if (parsed === null) { throw new Error("Malformed JSON response",); }
    if (seq !== previewSeq) { return; }
    const a = parsed as PreviewAsset;
    globalThis.__previewAsset = a;
    const modal = await ensurePreviewModal();
    if (!modal || seq !== previewSeq) { return; }
    modal.querySelector("[data-field='filename']",)!.textContent = a.filename || "Asset";
    modal.querySelector("[data-field='mime']",)!.textContent = a.mime_type || "";
    modal.querySelector("[data-field='size']",)!.textContent = formatSize(a.size_bytes ?? 0,);
    const body = modal.querySelector<HTMLElement>("[data-field='preview-body']",)!;
    await renderPreviewBody(body, a, seq,);
    if (seq !== previewSeq) { return; }
    await renderTagsPanel(id, () => seq === previewSeq,);
    if (seq !== previewSeq) { return; }
    modal.classList.add("open",);
    escapeState.arm(document.activeElement as HTMLElement | null, document,);
  } catch {
    /* ignore — preview is best-effort */
  }
}

/**
 * @returns {Promise<void>}
 */
export async function copyAssetUrl(): Promise<void> {
  const a = globalThis.__previewAsset;
  if (!a?.id) { return; }
  try {
    const url = (await requestSignedUrl(a.id, "raw",)) ??
      `${location.origin}/api/v1/assets/${encodeURIComponent(a.id,)}/raw`;

    await navigator.clipboard.writeText(url,);
    const { showToast, t, } = await import("./ui");
    showToast("success", t("toasts.urlCopied",),);
  } catch {
    const { showToast, t, } = await import("./ui");
    showToast("error", t("toasts.failedCopy",),);
  }
}

/**
 * @returns {Promise<void>}
 */
export async function downloadAsset(): Promise<void> {
  const a = globalThis.__previewAsset;
  if (!a?.id) { return; }
  try {
    // Prefer a signed `download` URL (server forces Content-Disposition:
    // attachment). Falls back to the direct endpoint for existing sessions.
    const url = (await requestSignedUrl(a.id, "download",)) ?? `/api/v1/assets/${encodeURIComponent(a.id,)}/download`;
    const el = document.createElement("a",);
    el.href = url;
    el.download = a.filename || "asset";
    // Append to the DOM before clicking: a detached anchor's click may not
    // initiate the download navigation in all Chromium contexts.
    el.style.display = "none";
    document.body.append(el,);
    el.click();
    el.remove();
  } catch {
    const { showToast, t, } = await import("./ui");
    showToast("error", t("toasts.failedDownload",),);
  }
}

/**
 * @returns {Promise<boolean>}
 */
export async function deleteAssetPreview(): Promise<boolean> {
  const { showToast, t, } = await import("./ui");
  const a = globalThis.__previewAsset;
  if (!a?.id || !confirm(t("gallery.confirmDeleteAsset",),)) { return false; }
  try {
    const res = await feFetch(`/api/v1/assets/${encodeURIComponent(a.id,)}`, { method: "DELETE", },);
    if (res.ok) {
      document.querySelector("#preview-modal",)?.classList.remove("open",);
      globalThis.__previewAsset = null;
      showToast("success", t("toasts.assetDeleted",),);
      const grid = document.querySelector("#asset-grid",);
      if (grid) {
        (globalThis.htmx as { trigger(el: HTMLElement, evt: string,): void }).trigger(grid as HTMLElement, "load",);
      }

      return true;
    }
  } catch {
    showToast("error", t("toasts.failedDelete",),);
  }

  return false;
}

// Single attachment point; loaders.d.ts derives these ambient signatures
// via `typeof import("./asset-preview")`.
Object.assign(globalThis, {
  openAssetPreview,
  copyAssetUrl,
  downloadAsset,
  deleteAssetPreview,
},);
