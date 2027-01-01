// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 282

/**
 * Gallery tagging (G7) frontend: renders the tag chips with add/remove/rename
 * via the preview modal, the metadata tag-proposition feed, and autocomplete.
 *
 * Split from `asset-preview.ts` to keep the preview bundle under the file-size
 * gate; `renderTagsPanel` is the entry point called from `openAssetPreview`.
 */
import { jsonStringifyOr, safeResponseJson, } from "../utils";
import { feFetch, } from "./fe-fetch";
import { escapeHtml, } from "./html-escape";
import { showToast, t, } from "./ui";

interface PreviewTag {
  id: string;
  tag: string;
  scope: "user" | "global";
  source: "manual" | "rag";
}

interface TagProposition {
  tag: string;
  provenance: "alt_text" | "filename";
}

/** Monotonic tags-panel request id: a slow earlier render must not paint over
 * the asset opened last; last asset rendered per panel element guards the
 * mutation-refresh path (submit/remove/rename/dismiss) after a switch. */
let tagsSeq = 0;
const panelAsset = new WeakMap<HTMLElement, string>();

/**
 * Render the tag chips, input, and proposition feed into the preview modal.
 * @param assetId
 */
export async function renderTagsPanel(assetId: string, isCurrent?: () => boolean,): Promise<void> {
  const panel = document.querySelector<HTMLElement>("[data-field='tags-panel']",);
  if (!panel) { return; }
  // Mutation-refresh calls (no isCurrent) must not repaint after the preview
  // switched to another asset; authoritative opens (isCurrent) claim the panel.
  if (!isCurrent && panelAsset.get(panel,) !== undefined && panelAsset.get(panel,) !== assetId) { return; }
  panelAsset.set(panel, assetId,);
  const seq = ++tagsSeq;
  const current = () => seq === tagsSeq && (isCurrent?.() ?? true);

  const [tagsOutcome, propOutcome,] = await Promise.allSettled([
    feFetch(`/api/v1/assets/${encodeURIComponent(assetId,)}/tags`,),
    feFetch(`/api/v1/assets/${encodeURIComponent(assetId,)}/tag-propositions`,),
  ],);

  if (!current()) { return; }

  // A failed /tags read must be visible — swallowing it into an empty list
  // read as "no tags". Propositions degrade independently: a failed
  // suggestions fetch never hides the tags themselves.
  if (tagsOutcome.status === "rejected" || !tagsOutcome.value.ok) {
    // eslint-disable-next-line no-restricted-syntax -- static literal, no data interpolation
    panel.innerHTML =
      `<div data-field="tags-error" style="padding: var(--space-3) var(--space-4); border-top: 1px solid var(--border); color: var(--color-danger, #c53030);">Failed to load tags.</div>`;

    showToast("error", t("toasts.failedLoadTags",),);

    return;
  }

  const tagsPayload = await safeResponseJson(tagsOutcome.value,);
  if (tagsPayload === null) { throw new Error("Malformed JSON response",); }
  const tags: PreviewTag[] = ((tagsPayload as any).tags as PreviewTag[] | undefined) ?? [];

  let propositions: TagProposition[] = [];
  if (propOutcome.status === "fulfilled" && propOutcome.value.ok) {
    const propositionsPayload = await safeResponseJson(propOutcome.value,);
    propositions = ((propositionsPayload as any)?.propositions as TagProposition[] | undefined) ?? [];
  }

  if (!current()) { return; }
  // eslint-disable-next-line no-restricted-syntax -- every tag/scope/provenance interpolation escapeHtml-d; rest is static form markup
  panel.innerHTML = `<div style="padding: var(--space-3) var(--space-4); border-top: 1px solid var(--border);">
    <div style="display:flex;flex-wrap:wrap;gap:var(--space-2);margin-bottom:var(--space-2)">${
    tags.map((tag,): string =>
      '<span class="tag" data-testid="asset-tag-' + escapeHtml(tag.tag,) + '">' + escapeHtml(tag.tag,) +
      (tag.scope === "global" ? ' <span class="tag-scope">global</span>' : "") +
      (tag.scope === "user"
        ? '<button type="button" class="tag-rename" data-rename-tag="' + escapeHtml(tag.tag,) +
          '" data-scope="user">\u270e</button>'
        : "") +
      '<button type="button" class="tag-remove" data-remove-tag="' + escapeHtml(tag.tag,) + '" data-scope="' +
      escapeHtml(tag.scope,) + '">&times;</button></span>'
    ).join("",)
  }</div>${
    propositions.length
      ? `<div style="display:flex;flex-wrap:wrap;gap:var(--space-2);margin-bottom:var(--space-2)">${
        propositions
          .map((p,): string =>
            '<span class="tag tag-proposal" data-testid="asset-proposal-' + escapeHtml(p.tag,) + '">' +
            escapeHtml(p.tag,) +
            (p.provenance === "alt_text" ? ' <span class="tag-source">alt</span>' : "") +
            '<button type="button" class="tag-proposal-accept" data-accept-tag="' + escapeHtml(p.tag,) +
            '">\u2713</button><button type="button" class="tag-proposal-dismiss" data-dismiss-tag="' +
            escapeHtml(p.tag,) + '">&times;</button></span>'
          ).join("",)
      }</div>`
      : ""
  }
    <form data-tag-form style="display:flex;gap:var(--space-2)">
      <input type="text" name="tag" data-tag-input placeholder="${
    escapeHtml(t("chats.galleryBulkTagAdd",),)
  }\u2026" autocomplete="off" style="flex:1" />
      <label style="display:flex;align-items:center;gap:var(--space-1);font-size:12px"><input type="checkbox" name="global" data-tag-global /> global</label>
      <button type="submit" class="btn btn-ghost">Add</button>
    </form>
    <div data-tag-edit style="display:none;margin-top:var(--space-2)"></div>
    <div data-autocomplete style="display:none;flex-wrap:wrap;gap:var(--space-1);margin-top:var(--space-2)"></div>
  </div>`;

  const form = panel.querySelector<HTMLFormElement>("[data-tag-form]",)!;
  const input = panel.querySelector<HTMLInputElement>("[data-tag-input]",)!;
  const ac = panel.querySelector<HTMLElement>("[data-autocomplete]",)!;

  // Monotonic request id (omniSearch idiom): a slow earlier autocomplete
  // must never overwrite suggestions for the query the user has now.
  const autocomplete = { seq: 0, };

  form.addEventListener("submit", async (e,) => {
    e.preventDefault();
    const value = input.value.trim();
    if (!value) { return; }
    const globalEl = panel.querySelector<HTMLInputElement>("[data-tag-global]",)!;
    await submitTag(assetId, value, globalEl.checked ? "global" : "user",);
  },);

  panel.querySelectorAll<HTMLButtonElement>("[data-remove-tag]",).forEach((btn,) => {
    btn.addEventListener("click", () => {
      void removeTag(assetId, btn.dataset.removeTag!, btn.dataset.scope as "user" | "global",);
    },);
  },);

  const edit = panel.querySelector<HTMLElement>("[data-tag-edit]",)!;
  panel.querySelectorAll<HTMLButtonElement>("[data-rename-tag]",).forEach((btn,) => {
    btn.addEventListener("click", () => {
      showRenameEditor(assetId, btn.dataset.renameTag!, edit,);
    },);
  },);

  panel.querySelectorAll<HTMLButtonElement>("[data-accept-tag]",).forEach((btn,) => {
    btn.addEventListener("click", () => void submitTag(assetId, btn.dataset.acceptTag!, "user",),);
  },);

  panel.querySelectorAll<HTMLButtonElement>("[data-dismiss-tag]",).forEach((btn,) => {
    btn.addEventListener("click", () => void dismissTag(assetId, btn.dataset.dismissTag!,),);
  },);

  let debounce: ReturnType<typeof setTimeout> | undefined;
  input.addEventListener("input", () => {
    clearTimeout(debounce,);
    const seq = ++autocomplete.seq;
    debounce = setTimeout(() => void renderAutocomplete(input.value, ac, seq, autocomplete,), 120,);
  },);
}

/**
 * Swap the edit slot to an inline rename form for `oldTag`. Submitting posts
 * the rename and re-renders the panel (which resets the slot).
 * @param assetId
 * @param oldTag
 * @param slot
 */
function showRenameEditor(assetId: string, oldTag: string, slot: HTMLElement,): void {
  slot.style.display = "flex";
  // eslint-disable-next-line no-restricted-syntax -- oldTag escapeHtml-d inside the value attribute; rest is static form markup
  slot.innerHTML = `<form data-rename-form style="display:flex;gap:var(--space-2);width:100%">
      <input type="text" name="newTag" data-rename-input value="${
    escapeHtml(oldTag,)
  }" autocomplete="off" style="flex:1" />
      <button type="submit" class="btn btn-ghost">Rename</button>
    </form>`;

  const form = slot.querySelector<HTMLFormElement>("[data-rename-form]",)!;
  form.addEventListener("submit", async (e,) => {
    e.preventDefault();
    const input = form.querySelector<HTMLInputElement>("[data-rename-input]",)!;
    const value = input.value.trim();
    if (!value || value === oldTag) { return; }
    await renameTag(assetId, oldTag, value,);
  },);
}

async function renderAutocomplete(
  query: string,
  container: HTMLElement,
  seq: number,
  request: { seq: number },
): Promise<void> {
  const q = query.trim();
  if (q === "") {
    container.style.display = "none";
    // eslint-disable-next-line no-restricted-syntax -- static empty-string clear, no HTML parsed
    container.innerHTML = "";
    return;
  }

  try {
    const res = await feFetch(`/api/v1/tag-autocomplete?q=${encodeURIComponent(q,)}`,);
    if (seq !== request.seq) { return; }
    if (!res.ok) { return; }
    const parsedJson3: unknown = await safeResponseJson(res,);
    if (parsedJson3 === null) { throw new Error("Malformed JSON response",); }
    const { tags, } = parsedJson3 as { tags: string[] };
    if (seq !== request.seq) { return; }
    // eslint-disable-next-line no-restricted-syntax -- every tag interpolation escapeHtml-d (label and data attribute)
    container.innerHTML = tags
      .slice(0, 8,)
      .map((t,) =>
        `<button type="button" class="tag" data-autocomplete-tag="${escapeHtml(t,)}">${escapeHtml(t,)}</button>`
      )
      .join("",);

    container.style.display = tags.length > 0 ? "flex" : "none";
    container.querySelectorAll<HTMLButtonElement>("[data-autocomplete-tag]",).forEach((btn,) => {
      btn.addEventListener("click", () => {
        const input = document.querySelector<HTMLInputElement>("[data-tag-input]",)!;
        input.value = btn.dataset.autocompleteTag!;
        container.style.display = "none";
        input.focus();
      },);
    },);
  } catch {
    if (seq !== request.seq) { return; }
    container.style.display = "none";
  }
}

async function submitTag(assetId: string, tag: string, scope: "user" | "global",): Promise<void> {
  const { showToast, t, } = await import("./ui");
  try {
    const res = await feFetch(`/api/v1/assets/${encodeURIComponent(assetId,)}/tags`, {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: jsonStringifyOr({ tag, scope, },),
    },);

    if (!res.ok) { throw new Error("failed",); }
    await renderTagsPanel(assetId,);
  } catch {
    showToast("error", t("toasts.failedAddTag",),);
  }
}

async function removeTag(assetId: string, tag: string, scope: "user" | "global",): Promise<void> {
  const { showToast, t, } = await import("./ui");
  try {
    const res = await feFetch(`/api/v1/assets/${encodeURIComponent(assetId,)}/tags`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", },
      body: jsonStringifyOr({ tag, scope, },),
    },);

    if (!res.ok) { throw new Error("failed",); }
    await renderTagsPanel(assetId,);
  } catch {
    showToast("error", t("toasts.failedRemoveTag",),);
  }
}

/**
 * Rename a user-scoped tag; the panel re-renders so chips, item detail, and
 * (on next gallery render) filter facets all reflect the new name.
 * @param assetId
 * @param oldTag
 * @param newTag
 */
async function renameTag(assetId: string, oldTag: string, newTag: string,): Promise<void> {
  const { showToast, t, } = await import("./ui");
  try {
    const res = await feFetch(`/api/v1/assets/${encodeURIComponent(assetId,)}/tags/rename`, {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: jsonStringifyOr({ oldTag, newTag, scope: "user", },),
    },);

    if (!res.ok) { throw new Error("failed",); }
    await renderTagsPanel(assetId,);
  } catch {
    showToast("error", t("toasts.failedRenameTag",),);
  }
}

async function dismissTag(assetId: string, tag: string,): Promise<void> {
  const { showToast, t, } = await import("./ui");
  try {
    const res = await feFetch(`/api/v1/assets/${encodeURIComponent(assetId,)}/tag-propositions`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", },
      body: jsonStringifyOr({ tag, },),
    },);

    if (!res.ok) { throw new Error("failed",); }
    await renderTagsPanel(assetId,);
  } catch {
    showToast("error", t("toasts.failedDismiss",),);
  }
}
