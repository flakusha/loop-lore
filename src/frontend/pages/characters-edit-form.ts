// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 312

// ── Character edit form (served at /character/:id/edit) ────────────
// Wire the edit form's Save / Upload Avatar / Remove buttons, which were
// declared in loaders.d.ts but never implemented. Fields mirror the fields
// serveCharacterEditForm renders; the PUT contract is ActorUpdateBody.

import { safeResponseJson, } from "../../utils";
import { avatarFocusPosition, } from "../alpine/avatar-focus";
import { jsonBody, } from "../alpine/json";
import { createFocalLoader, makeExplicitRowFetcher, } from "../avatar-focal";
import { feFetch, } from "../fe-fetch";
import { escapeHtml, } from "../html-escape";
import { showToast, t, } from "../ui";
import { type ActorPinTosGuard, buildActorPin, createActorPinTosGuard, } from "./actor-pin";
import { readAlternateGreetings, } from "./characters-edit-alternate-greetings";

let actorPinTosGuard: ActorPinTosGuard | undefined;

/** Show/hide the pick-time ToS warning for the current guard verdict. */
function renderActorPinTosWarning(): void {
  const box = document.querySelector<HTMLElement>("#edit-actor-pin-tos-warning",);
  if (!box || !actorPinTosGuard) { return; }
  box.style.display = actorPinTosGuard.needsWarning() ? "" : "none";
  const text = document.querySelector<HTMLElement>("#edit-actor-pin-tos-warning-text",);
  if (text) {
    text.textContent = t("chat.pin.tosWarning", { name: actorPinTosGuard.provider(), },);
  }

  const notice = document.querySelector<HTMLElement>("#edit-actor-pin-tos-notice",);
  if (notice) {
    notice.textContent = `ⓘ ${t("chat.pin.tosNotice", { name: actorPinTosGuard.provider(), },)}`;
  }

  const ack = document.querySelector<HTMLInputElement>("#edit-actor-pin-tos-ack",);
  if (ack) { ack.checked = actorPinTosGuard.acknowledged(); }
}

/** Lazily create the in-session actor-pin ToS guard (server verdict lookup). */
function ensureActorPinTosGuard(): ActorPinTosGuard {
  actorPinTosGuard ??= createActorPinTosGuard(async (name,) => {
    const res = await feFetch(`/api/v1/providers/${encodeURIComponent(name,)}/restriction`,);
    if (!res.ok) { throw new Error(`restriction lookup failed: ${res.status}`,); }
    const body = await safeResponseJson(res,) as { restriction?: unknown; uses?: unknown } | null;
    const restriction = typeof body?.restriction === "string" ? body.restriction : null;
    const uses = Array.isArray(body?.uses,)
      ? body.uses.filter((row,): row is { use: string; verdict: string; acknowledged: boolean } =>
        typeof row === "object" && row !== null &&
        typeof (row as Record<string, unknown>).use === "string" &&
        typeof (row as Record<string, unknown>).verdict === "string"
      ).map((row,) => ({ ...row, acknowledged: (row as { acknowledged?: unknown }).acknowledged === true, }))
      : undefined;

    return { restriction, ...(uses ? { uses, } : {}), };
  }, { onChange: renderActorPinTosWarning, },);

  return actorPinTosGuard;
}

/**
 * @param id - form field element id
 * @returns the field value, or empty string when missing
 */
function editField(id: string,): string {
  return document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`,)?.value ?? "";
}

/**
 * Numeric field reader — undefined when the element is missing or empty so
 * JSON.stringify drops the key and the stored value stays untouched.
 * @param id
 */
function editNumberField(id: string,): number | undefined {
  const raw = editField(id,);
  if (raw === "") { return undefined; }
  const n = Number(raw,);
  return Number.isFinite(n,) ? n : undefined;
}

/** Apply the slider values to the avatar preview crop + value readouts. */
globalThis.updateAvatarFocusPreview = function(event?: Event,) {
  // Slider input marks the asset dirty: the async row prefill never applies.
  if (event?.type === "input") {
    const dirtyId = editField("char-avatar-id",);
    if (dirtyId) { focalDirty.add(dirtyId,); }
  }

  for (const axis of ["x", "y",] as const) {
    const val = document.querySelector(`#edit-avatar-focus-${axis}-val`,);
    const slider = document.querySelector<HTMLInputElement>(`#edit-avatar-focus-${axis}`,);
    if (val && slider) { val.textContent = slider.value; }
  }

  const img = document.querySelector<HTMLElement>("#avatar-preview img",);
  if (!img) { return; }
  img.style.objectPosition = avatarFocusPosition({
    focusX: editNumberField("edit-avatar-focus-x",),
    focusY: editNumberField("edit-avatar-focus-y",),
  },);

  // Per-asset avatar_circle row prefills the sliders on first sight only, and
  // only while they still hold the values captured at request start: a drag
  // that raced the fetch always wins. Misses are not marked initialized (the
  // loader still caches the miss for the page session).
  const assetId = editField("char-avatar-id",);
  if (!assetId || focalInitialized.has(assetId,)) { return; }
  const startX = editField("edit-avatar-focus-x",);
  const startY = editField("edit-avatar-focus-y",);
  void avatarCircleFocal(assetId,).then((anchor,) => {
    if (!anchor || focalDirty.has(assetId,)) { return; }
    if (editField("edit-avatar-focus-x",) !== startX || editField("edit-avatar-focus-y",) !== startY) { return; }
    focalInitialized.add(assetId,);
    const x = String(Math.round(anchor.x * 100,),);
    const y = String(Math.round(anchor.y * 100,),);
    const xSlider = document.querySelector<HTMLInputElement>("#edit-avatar-focus-x",);
    const ySlider = document.querySelector<HTMLInputElement>("#edit-avatar-focus-y",);
    if (xSlider) { xSlider.value = x; }
    if (ySlider) { ySlider.value = y; }
    globalThis.updateAvatarFocusPreview();
  },);
};

/** Form-open entry: reset the ack and resolve any stored pin verdict. */
globalThis.initActorPinTosWarning = function() {
  if (!document.querySelector("#edit-actor-pin-provider",)) { return; }
  ensureActorPinTosGuard().reset(editField("edit-actor-pin-provider",),);
  renderActorPinTosWarning();
};

/** Provider input entry: debounce-fetch the restriction verdict. */
globalThis.onActorPinProviderInput = function() {
  if (!document.querySelector("#edit-actor-pin-provider",)) { return; }
  ensureActorPinTosGuard().onProviderInput(editField("edit-actor-pin-provider",),);
};

/** Click-through checkbox entry: record the in-session acknowledgement. */
globalThis.onActorPinTosAckChange = function(input: HTMLInputElement,) {
  ensureActorPinTosGuard().setAcknowledged(input.checked,);
};

globalThis.saveCharacterEdit = async function(characterId: string,) {
  if (document.querySelector("#edit-actor-pin-provider",)) {
    const guard = ensureActorPinTosGuard();
    guard.syncProvider(editField("edit-actor-pin-provider",),);
    // A save racing the debounced fetch must not read pending as
    // unrestricted: settle the CURRENT provider verdict first
    // (bounded; failure/timeout keeps the prior no-warning state).
    await guard.whenSettled();
    if (guard.isBlocked()) {
      showToast("error", t("chat.pin.tosBlocked",),);
      return;
    }
  }

  const body = jsonBody({
    displayName: editField("edit-name",),
    description: editField("edit-desc",),
    systemPrompt: editField("edit-system",),
    personality: editField("edit-personality",),
    appearance: editField("edit-appearance",),
    defaultOutfit: editField("edit-outfit",) || undefined,
    welcomeMessage: editField("edit-greeting",),
    alternateGreetings: readAlternateGreetings(),
    scenario: editField("edit-scenario",),
    mesExample: editField("edit-example",),
    postHistoryInstructions: editField("edit-post-history",),
    // avatarAssetId: null clears the avatar; the hidden input holds the
    // latest uploaded id OR empty string when removed.
    avatarAssetId: editField("char-avatar-id",) || null,
    // 5-tier NSFW content rating; unchanged when the selector is absent.
    contentRating: editField("edit-content-rating",) || undefined,
    // Avatar crop focus percentages; omitted when the sliders are absent.
    avatarFocusX: editNumberField("edit-avatar-focus-x",),
    avatarFocusY: editNumberField("edit-avatar-focus-y",),
    voiceDescription: editField("edit-voice-desc",),
    // Empty hidden input means "keep the current sample"; a non-empty id is
    // attached by the update route after the optimistic-locked write.
    voiceSampleAssetId: editField("char-voice-id",) || null,
    // Explicit removal flag; undefined drops out of the JSON so untouched
    // forms keep the current sample.
    removeVoiceSample: editField("char-voice-remove",) === "1" || undefined,
    // Per-actor autorouting pin; always sent when the pin inputs render
    // so blank fields clear the stored pin (nulls). Omitted entirely
    // when the inputs are absent (older cached form markup).
    actorPin: document.querySelector("#edit-actor-pin-provider",)
      ? buildActorPin({
        actorPinProvider: editField("edit-actor-pin-provider",),
        actorPinModel: editField("edit-actor-pin-model",),
      },)
      : undefined,
    // CHAR-1 optimistic concurrency: version captured when the form loaded.
    contentVersion: editNumberField("char-data-version",),
  },);

  try {
    const res = await feFetch(`/api/v1/actors/${characterId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", },
      body,
    },);

    if (res.ok) {
      // Mirror the sliders into the asset's avatar_circle transform row. The
      // actor columns stay (documented legacy fallback) so older clients and
      // unchanged render paths keep working; the resolver prefers this row.
      const avatarAssetId = editField("char-avatar-id",);
      const focusX = editNumberField("edit-avatar-focus-x",);
      const focusY = editNumberField("edit-avatar-focus-y",);
      if (avatarAssetId && focusX !== undefined && focusY !== undefined) {
        try {
          await feFetch(`/api/v1/assets/${avatarAssetId}/transform`, {
            method: "PUT",
            headers: { "Content-Type": "application/json", },
            body: jsonBody({ context: "avatar_circle", focalPointX: focusX / 100, focalPointY: focusY / 100, },),
          },);
        } catch {
          // The explicit row still wins on the next load, so a silent failure
          // would show stale framing: tell the user instead.
          showToast("error", t("toasts.failedSaveCharacter",),);
        }
      }

      // Save internal traits in parallel
      const saveTraits = (globalThis as Record<string, unknown>).saveInternalTraits;
      if (typeof saveTraits === "function") {
        await saveTraits(characterId,);
      }

      // Save proactive messaging config (when inside a chat context)
      const saveProactive = (globalThis as Record<string, unknown>).saveProactiveConfig;
      if (typeof saveProactive === "function") {
        await saveProactive(characterId,);
      }

      showToast("success", t("toasts.characterSaved",),);
      location.assign("/views/characters",);
    } else {
      let message = t("toasts.failedSaveCharacter",);
      try {
        const data = await safeResponseJson(res,) as any;
        if (data === null) { throw new Error("Malformed JSON response",); }
        message = data?.message ?? message;
      } catch {
        /* keep default message */
      }

      showToast("error", message,);
    }
  } catch {
    showToast("error", t("toasts.failedSaveCharacter",),);
  }
};

globalThis.uploadAvatar = async function(input: HTMLInputElement,) {
  const file = input.files?.[0];
  if (!file) { return; }
  const formData = new FormData();
  formData.append("file", file,);
  formData.append("alt_text", file.name,);
  try {
    const res = await feFetch("/api/v1/assets", { method: "POST", body: formData, },);
    if (!res.ok) {
      showToast("error", t("toasts.avatarUploadFailed",),);
      return;
    }

    const asset = await safeResponseJson(res,) as any;
    if (asset === null) { throw new Error("Malformed JSON response",); }
    const hidden = document.querySelector<HTMLInputElement>("#char-avatar-id",);
    if (hidden) { hidden.value = asset.id; }
    const preview = document.querySelector("#avatar-preview",);
    if (preview) {
      // eslint-disable-next-line no-restricted-syntax -- asset.id escapeHtml-d; only static img markup otherwise
      preview.innerHTML = `<img src="/api/v1/assets/${
        escapeHtml(asset.id,)
      }/thumb" style="width:100%;height:100%;object-fit:cover" alt="Avatar" />`;
    }

    showToast("success", t("toasts.avatarUploadedApply",),);
  } catch {
    showToast("error", t("toasts.avatarUploadFailed",),);
  }
};

globalThis.uploadVoiceSample = async function(input: HTMLInputElement, targetId = "char-voice-id",) {
  const file = input.files?.[0];
  if (!file) { return; }
  if (file.type && !file.type.startsWith("audio/",)) {
    showToast("error", t("toasts.voiceMustBeAudio",),);
    return;
  }

  const formData = new FormData();
  formData.append("file", file,);
  formData.append("alt_text", file.name,);
  try {
    const res = await feFetch("/api/v1/assets", { method: "POST", body: formData, },);
    if (!res.ok) {
      showToast("error", t("toasts.voiceUploadFailed",),);
      return;
    }

    const asset = await safeResponseJson(res,) as any;
    if (asset === null) { throw new Error("Malformed JSON response",); }
    const hidden = document.querySelector<HTMLInputElement>(`#${targetId}`,);
    if (hidden) { hidden.value = asset.id; }
    const removeFlag = document.querySelector<HTMLInputElement>("#char-voice-remove",);
    if (removeFlag) { removeFlag.value = ""; }
    const hint = document.querySelector<HTMLElement>(`#${targetId}-hint`,);
    if (hint) { hint.textContent = t("toasts.voiceSelected", { name: file.name, },); }
    showToast("success", t("toasts.voiceUploadedApply",),);
  } catch {
    showToast("error", t("toasts.voiceUploadFailed",),);
  }
};

globalThis.clearVoiceSample = function() {
  const hidden = document.querySelector<HTMLInputElement>("#char-voice-id",);
  if (hidden) { hidden.value = ""; }
  const flag = document.querySelector<HTMLInputElement>("#char-voice-remove",);
  if (flag) { flag.value = "1"; }
  showToast("info", t("toasts.voiceRemovedApply",),);
};

globalThis.pickCharacterAvatar = function() {
  globalThis.openAssetPicker({
    accept: "image",
    title: t("common.chooseFromGallery",),
    onSelect: (asset,) => {
      const hidden = document.querySelector<HTMLInputElement>("#char-avatar-id",);
      if (hidden) { hidden.value = asset.id; }
      const preview = document.querySelector("#avatar-preview",);
      if (preview) {
        // eslint-disable-next-line no-restricted-syntax -- asset.id escapeHtml-d; only static img markup otherwise
        preview.innerHTML = `<img src="/api/v1/assets/${
          escapeHtml(asset.id,)
        }/thumb" style="width:100%;height:100%;object-fit:cover" alt="Avatar" />`;
      }

      showToast("success", t("toasts.avatarUploadedApply",),);
    },
  },);
};

globalThis.clearAvatar = function() {
  const hidden = document.querySelector<HTMLInputElement>("#char-avatar-id",);
  if (hidden) { hidden.value = ""; }
  const preview = document.querySelector("#avatar-preview",);
  // eslint-disable-next-line no-restricted-syntax -- static literal, no data interpolation
  if (preview) { preview.innerHTML = "<span>👤</span>"; }
  showToast("info", t("toasts.avatarClearedApply",),);
};

/** Per-asset avatar_circle focal rows (explicit only; memoized). */
const avatarCircleFocal = createFocalLoader(makeExplicitRowFetcher("avatar_circle",),);

/** Asset ids whose explicit row was already applied to the sliders. */
const focalInitialized = new Set<string>();

/** Asset ids the user moved a slider for; the row never applies after that. */
const focalDirty = new Set<string>();
