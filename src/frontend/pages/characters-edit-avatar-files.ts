// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Character edit form: avatar + voice asset file handlers ────────
// Split from characters-edit-form.ts; loaded via side-effect import.

import { safeResponseJson, } from "../../utils";
import { feFetch, } from "../fe-fetch";
import { escapeHtml, } from "../html-escape";
import { showToast, t, } from "../ui";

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
