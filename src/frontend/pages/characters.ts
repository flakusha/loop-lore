// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 264
// ── Characters page: search, detail modal, actions ────────────
import { safeResponseJson, } from "../../utils";
import { jsonBody, } from "../alpine/json";
import { log as rootLog, } from "../alpine/logger";
import { fetchMood, happinessColor, moodToEmoji, moodToLabel, } from "../alpine/mood-panel";
import { $, refreshHtmx, } from "../dom";
import { feFetch, } from "../fe-fetch";
import { escapeHtml, } from "../html-escape";
import { showToast, t, } from "../ui";
import { fetchPartial, filterCards, } from "./shared";

// Initialize traits + proactive messaging modules
import { initProactive, } from "./characters-proactive";
import "./characters-edit-form";
import { loadCharacterGallery, unlinkCharacterAsset, } from "./characters-gallery";
import { initJourney, loadCharacterJourney, } from "./characters-journey";
import "./characters-journal-keyphrases";
import { initTraits, } from "./characters-traits";
import "../character-growth-editor";

const log = rootLog.child({ module: "characters-page", },);

/** Monotonic card-selection guard: a slow earlier actor fetch must not
 * populate the modal after a newer card was opened. */
let selectSeq = 0;

export function filterCharacters() {
  const query = document.querySelector<HTMLInputElement>("#character-search",)?.value ?? "";
  filterCards({
    containerId: "#character-grid",
    cardSelector: ".character-card",
    nameSelector: ".name",
    descSelector: ".description",
    query,
    emptyIcon: "👤",
    emptyTitle: t("characters.noCharactersMatchSearch",),
  },);
}

/** Lazy-init the character detail modal; returns null if unavailable. */
async function ensureModal(): Promise<HTMLElement | null> {
  const existing = document.querySelector<HTMLElement>("#character-detail-modal",);
  if (existing) { return existing; }

  const container = document.querySelector("#modal-container",);
  if (!container) { return null; }
  const html = await fetchPartial("/partials/characters/detail-modal",);
  if (!html) { return null; }
  // eslint-disable-next-line no-restricted-syntax -- allowlisted: same-origin static partial (partials/characters/detail-modal) behind the null guard above; no user input in the serving path
  container.innerHTML = html;
  if (globalThis.Alpine) { globalThis.Alpine.initTree(container as HTMLElement,); }
  return document.querySelector<HTMLElement>("#character-detail-modal",);
}

async function loadCharacterRig(modal: HTMLElement, actorId: string,): Promise<void> {
  const summary = modal.querySelector<HTMLElement>("[data-field=\x27rig-summary\x27]",);
  const editLink = modal.querySelector<HTMLAnchorElement>("[data-field=\x27rig-edit-link\x27]",);
  if (editLink) { editLink.href = `/characters/${encodeURIComponent(actorId,)}/edit`; }
  if (!summary) { return; }
  try {
    const resp = await feFetch(`/api/v1/actors/${encodeURIComponent(actorId,)}/rig`,);
    const data = await safeResponseJson(resp,) as
      | {
        rig?: { manifestAssetId?: string; manifest?: { name?: string } | null } | null;
        rigStatus?: "ok" | "missing" | "invalid";
        rigError?: string;
      }
      | null;

    if (data?.rigStatus === "invalid") {
      const reason = typeof data.rigError === "string" && data.rigError ? data.rigError : "invalid manifest";
      summary.textContent = `Rig: invalid manifest (${reason})`;
      return;
    }

    const rig = data?.rig ?? null;
    if (!rig) {
      summary.textContent = "No rig attached";
      return;
    }

    const name = (typeof rig.manifest?.name === "string" && rig.manifest.name) || rig.manifestAssetId;
    summary.textContent = name ? `Rig: ${name}` : "Rig attached";
  } catch {
    summary.textContent = "No rig attached";
  }
}

/**
 * Fill modal with character data and mood.
 * @param modal
 * @param char
 * @param id
 */
async function populateModal(modal: HTMLElement, char: Record<string, unknown>, id: string,): Promise<void> {
  modal.querySelector("[data-field='name']",)!.textContent = (char.display_name || char.name || "") as string;
  modal.querySelector("[data-field='description']",)!.textContent = (char.description || "No description") as string;
  modal.querySelector("[data-field='system-prompt']",)!.textContent =
    (char.system_prompt || "No system prompt") as string;

  const avatarId = char.avatar_asset_id as string | undefined;
  // eslint-disable-next-line no-restricted-syntax -- avatarId encodeURIComponent-d and escapeHtml-d; fallback is a static literal
  modal.querySelector("[data-field='avatar']",)!.innerHTML = avatarId
    ? `<img src="/api/v1/assets/${
      escapeHtml(encodeURIComponent(avatarId,),)
    }/thumb" style="width:100%;height:100%;object-fit:cover" alt="Avatar" />`
    : "<span>👤</span>";

  modal.querySelector("[data-action='start-chat']",)?.setAttribute("data-id", id,);
  modal.querySelector("[data-action='edit-char']",)?.setAttribute("data-id", id,);
  modal.querySelector("[data-action='delete-char']",)?.setAttribute("data-id", id,);
  modal.querySelector("[data-action='submit-for-review']",)?.setAttribute("data-id", id,);
  modal.classList.add("open",);
  await loadCharacterGallery(modal, id,);
  await loadCharacterJourney(modal, id,);
  await loadCharacterRig(modal, id,);
  if (modal.querySelector("[data-action='start-chat']",)?.getAttribute("data-id",) !== id) { return; }

  const moodSection = modal.querySelector<HTMLElement>("[data-field='mood-section']",);
  if (!moodSection) { return; }
  const mood = await fetchMood(id,);
  if (!mood) { return; }
  // A newer card may have been populated while mood fetched (its sync paint
  // rewrites data-id); never paint this character's mood over that one.
  if (modal.querySelector("[data-action='start-chat']",)?.getAttribute("data-id",) !== id) { return; }
  moodSection.style.display = "block";
  const emojiEl = modal.querySelector<HTMLElement>("[data-field='mood-emoji']",);
  const labelEl = modal.querySelector<HTMLElement>("[data-field='mood-label']",);
  const barEl = modal.querySelector<HTMLElement>("[data-field='mood-bar']",);
  const happinessEl = modal.querySelector<HTMLElement>("[data-field='mood-happiness']",);
  if (emojiEl) { emojiEl.textContent = moodToEmoji(mood.currentMood,); }
  if (labelEl) { labelEl.textContent = moodToLabel(mood.currentMood,); }
  if (barEl) {
    barEl.style.width = `${mood.happiness}%`;
    barEl.style.backgroundColor = happinessColor(mood.happiness,);
  }

  if (happinessEl) { happinessEl.textContent = `${mood.happiness}%`; }
}

export { unlinkCharacterAsset, };

export async function selectCharacterCard(id: string,) {
  const seq = ++selectSeq;
  const modal = await ensureModal();
  if (!modal) {
    showToast("error", t("toasts.characterDetailUnavailable",),);
    return;
  }

  // feFetch rejects every non-2xx, so a failed actor fetch lands in the catch
  // below rather than an !resp.ok branch.
  let char: Record<string, unknown>;
  try {
    const resp = await feFetch(`/api/v1/actors/${id}`,);
    const parsedJson: unknown = await safeResponseJson(resp,);
    if (parsedJson === null) { throw new Error("Malformed JSON response",); }
    char = parsedJson as any;
  } catch (error) {
    log.error("Failed to fetch actor", undefined, {
      status: error instanceof Error && "status" in error ? error.status : undefined,
      id,
    },);

    showToast("error", t("toasts.failedLoadCharacter",),);
    return;
  }

  if (seq !== selectSeq) { return; }
  try {
    await populateModal(modal, char, id,);
  } catch {
    showToast("error", t("toasts.failedLoadCharacter",),);
  }
}

export async function startChatFromChar(btn: HTMLElement,) {
  const id = btn.dataset.id;
  if (!id) {
    showToast("error", t("toasts.characterNotLoaded",),);
    return;
  }

  try {
    const res = await feFetch("/api/v1/chats", {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: jsonBody({ name: "Chat", type: "direct", mode: "direct", participantIds: [id,], },),
    },);

    if (res.ok) {
      const data = await safeResponseJson(res,) as any;
      if (data === null) { throw new Error("Malformed JSON response",); }
      location.assign(`/views/chat?chatid=${encodeURIComponent(data.id,)}`,);
    } else {
      showToast("error", t("toasts.failedStartChat",),);
    }
  } catch {
    showToast("error", t("toasts.failedStartChat",),);
  }
}

export function editCharacter(btn: HTMLElement,) {
  const id = btn.dataset.id;
  if (id) { location.assign(`/character/${encodeURIComponent(id,)}/edit`,); }
}

export async function deleteCharacter(btn: HTMLElement,) {
  const id = btn.dataset.id;
  if (!id || !confirm(t("characters.confirmDelete",),)) { return; }
  try {
    const res = await feFetch(`/api/v1/actors/${id}`, {
      method: "DELETE",
    },);

    if (res.ok) {
      document.querySelector("#character-detail-modal",)?.classList.remove("open",);
      showToast("success", t("toasts.characterDeleted",),);
      refreshHtmx("#character-grid",);
    } else {
      showToast("error", t("toasts.failedDeleteCharacter",),);
    }
  } catch {
    showToast("error", t("toasts.failedDeleteCharacter",),);
  }
}

export async function submitSelectedForReview(btn: HTMLElement,) {
  const id = btn.dataset.id;
  if (!id) { return; }
  try {
    const res = await feFetch(`/api/v1/characters/${id}/submit-for-review`, {
      method: "POST",
    },);

    if (res.ok) {
      showToast("success", t("toasts.characterSubmittedForReview",),);
      refreshHtmx("#character-grid",);
    } else {
      const err = (await safeResponseJson(res,) ?? ({})) as { message?: string };
      showToast("error", err.message || t("toasts.failedSubmitForReview",),);
    }
  } catch {
    showToast("error", t("toasts.networkError",),);
  }
}

export function exportCharacter(btn: HTMLElement,) {
  // The export modal partial does not carry data-character-id itself, but it
  // is rendered inside a context that does (e.g. #character-chat-list,
  // #character-edit-form, or the grid). Walk up to the nearest ancestor with
  // the attribute. Fall back to the modal element for callers that set it
  // explicitly. Fix for BUG-character-export-broken-export-modal-missing-data-character-id.
  const modal = btn.closest(".modal",);
  if (!modal) {
    log.error("No modal found",);
    return;
  }

  const format = $<HTMLInputElement>('input[name="export-format"]:checked', modal,)?.value;

  const characterId = btn.closest("[data-character-id]",)?.getAttribute("data-character-id",) ??
    (modal as HTMLElement).dataset.characterId;

  if (!characterId) {
    log.error("No character ID found",);
    return;
  }

  // Trigger download - backend uses /api/v1/actors/:actorId/export
  const fmt = format && format !== "undefined" ? format : "json";
  globalThis.location.assign(
    `/api/v1/actors/${encodeURIComponent(characterId,)}/export?format=${encodeURIComponent(fmt,)}`,
  );

  closeModal(btn,);
}

// Attached for onclick/x-data; loaders.d.ts derives these ambient signatures via `typeof import("./pages/characters")`.
Object.assign(globalThis, {
  filterCharacters,
  unlinkCharacterAsset,
  selectCharacterCard,
  startChatFromChar,
  editCharacter,
  deleteCharacter,
  submitSelectedForReview,
  exportCharacter,
},);

initTraits(feFetch,);
initProactive(feFetch,);
initJourney(feFetch,);
