// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Character detail-modal gallery tab (epic-character-growth).
 *
 * Split from ./characters.ts to stay under the size gate. Loads the
 * character's linked gallery assets (avatars) and owns the unlink control
 * (DELETE the asset link, then refresh the same tab).
 */

import { $, eventTarget, } from "../dom";
import { feFetch, } from "../fe-fetch";
import { escapeHtml, } from "../html-escape";
import { showToast, t, } from "../ui";
import { fetchOkJson, } from "./shared";

/** Gallery containers already wired with the delegated unlink listener. */
const wiredContainers = new WeakSet<HTMLElement>();

/** Per-container load sequence: switching characters must not let a slow
 * earlier gallery paint over the character now in the modal. */
const gallerySeqs = new WeakMap<HTMLElement, number>();

/**
 * Unlink an asset from the character, then refresh the gallery tab.
 * @param btn - the unlink button (carries the actor + asset ids)
 */
export async function unlinkCharacterAsset(btn: HTMLElement,): Promise<void> {
  const actorId = btn.dataset.actorId;
  const assetId = btn.dataset.assetId;
  const modal = btn.closest<HTMLElement>("#character-detail-modal",);
  if (!actorId || !assetId || !modal) { return; }
  try {
    const res = await feFetch(
      `/api/v1/actors/${encodeURIComponent(actorId,)}/assets/${encodeURIComponent(assetId,)}`,
      { method: "DELETE", },
    );

    if (res.ok) {
      showToast("success", t("toasts.assetUnlinked",),);
      await loadCharacterGallery(modal, actorId,);
    } else {
      showToast("error", t("toasts.failedUnlinkAsset",),);
    }
  } catch {
    showToast("error", t("toasts.failedUnlinkAsset",),);
  }
}

/**
 * Load the character's linked gallery assets (avatars) into the modal's Gallery tab.
 * @param modal
 * @param id
 */
export async function loadCharacterGallery(modal: HTMLElement, id: string,): Promise<void> {
  const container = $<HTMLElement>("[data-field='gallery']", modal,);

  if (!container) { return; }
  const seq = (gallerySeqs.get(container,) ?? 0) + 1;
  gallerySeqs.set(container, seq,);
  const current = () => gallerySeqs.get(container,) === seq;
  // The gallery markup is injected as a string, so the unlink control is
  // wired here (delegated on the container) - it must not depend on a
  // global being present.
  if (!wiredContainers.has(container,)) {
    wiredContainers.add(container,);
    container.addEventListener("click", (event: Event,) => {
      const target = eventTarget(event,);
      if (!target) { return; }
      const button = target.closest<HTMLElement>("[data-action='unlink-asset']",);
      if (button) {
        void unlinkCharacterAsset(button,);
      }
    },);
  }

  try {
    const avatars = await fetchOkJson<Array<{ id: string; assetId: string; label: string }>>(
      feFetch,
      `/api/v1/actors/${encodeURIComponent(id,)}/avatars`,
      "avatars",
    );

    if (!current()) { return; }
    if (!Array.isArray(avatars,) || avatars.length === 0) {
      // eslint-disable-next-line no-restricted-syntax -- static markup, only the localized literal is interpolated
      container.innerHTML = `<div data-field='gallery-empty'>${
        escapeHtml(t("characters.gallery.noLinkedAssets",),)
      }</div>`;

      return;
    }

    if (!current()) { return; }
    // eslint-disable-next-line no-restricted-syntax -- av.assetId, av.label and id escapeHtml-d; rest is static gallery markup
    container.innerHTML = Array.from(
      avatars,
      (av,) =>
        `<div class="avatar-gallery-item" style="display:flex;flex-direction:column;align-items:center;gap:var(--space-1)">
      <div style="width:56px;height:56px;border-radius:var(--radius-sm);overflow:hidden;background:var(--bg-tertiary);border:1px solid var(--border-default)">
        <img src="/api/v1/assets/${escapeHtml(encodeURIComponent(av.assetId,),)}/thumb" alt="${
          escapeHtml(av.label || t("characters.gallery.avatar",),)
        }" style="width:100%;height:100%;object-fit:cover" />
      </div>
      <span style="font-size:var(--fs-base-xs);color:var(--text-secondary);max-width:56px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${
          escapeHtml(av.label || "",)
        }</span>
      <button class="btn btn-ghost btn-sm" data-action="unlink-asset" data-asset-id="${
          escapeHtml(av.assetId,)
        }" data-actor-id="${escapeHtml(id,)}" title="${
          escapeHtml(t("characters.gallery.unlinkFromCharacter",),)
        }">\u2715 ${escapeHtml(t("characters.gallery.unlink",),)}</button>
    </div>`,
    ).join("",);

    // The Unlink buttons carry Alpine `x-on:click` bindings — hydrate the
    // freshly-rendered subtree (same idiom as characters.ts ensureModal).
    if (globalThis.Alpine) { globalThis.Alpine.initTree(container,); }
  } catch {
    if (!current()) { return; }
    // eslint-disable-next-line no-restricted-syntax -- static markup, only the localized literal is interpolated
    container.innerHTML = `<div data-field='gallery-empty'>${
      escapeHtml(t("characters.gallery.failedLoadGallery",),)
    }</div>`;
  }
}
