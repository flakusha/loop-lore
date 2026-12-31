// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 525
// ── Character edit form (served at /character/:id/edit) ────────────
// Wire the edit form's Save / Upload Avatar / Remove buttons, which were
// declared in loaders.d.ts but never implemented. Fields mirror the fields
// serveCharacterEditForm renders; the PUT contract is ActorUpdateBody.
import "./characters-edit-avatar-files";

import { resolveRigParts, } from "../../characters/services/rig/compose";
import type { RigManifestV1, } from "../../characters/services/rig/types";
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

/** Per-asset avatar_circle focal rows (explicit only; memoized). */
const avatarCircleFocal = createFocalLoader(makeExplicitRowFetcher("avatar_circle",),);

/** Asset ids whose explicit row was already applied to the sliders. */
const focalInitialized = new Set<string>();

/** Asset ids the user moved a slider for; the row never applies after that. */
const focalDirty = new Set<string>();

type RigManifestLike = { name?: unknown; baseSize?: { w?: number; h?: number }; parts?: unknown };
type RigRefLike = { manifestAssetId?: string; manifest?: RigManifestLike };
type RigStatusLike = "ok" | "missing" | "invalid";

type RigGetLike = {
  rig?: RigRefLike | null;
  rigStatus?: RigStatusLike;
  manifestAssetId?: string;
  rigError?: string;
};
function errorMessage(data: unknown, fallback: string,): string {
  if (data && typeof data === "object") {
    const rec = data as Record<string, unknown>;
    if (typeof rec.message === "string" && rec.message) { return rec.message; }
    if (typeof rec.error === "string" && rec.error) { return rec.error; }
  }

  return fallback;
}

function rigStatusText(data: RigGetLike | null,): string {
  if (!data) { return t("characters.rig.statusNone",); }
  if (data.rigStatus === "invalid") {
    const reason = typeof data.rigError === "string" && data.rigError
      ? data.rigError
      : t("characters.rig.statusUnknownError",);

    const id = typeof data.manifestAssetId === "string" && data.manifestAssetId ? data.manifestAssetId : "";
    return id
      ? t("characters.rig.statusInvalidWithId", { reason, id, },)
      : t("characters.rig.statusInvalid", { reason, },);
  }

  if (data.rigStatus === "ok" && data.rig && typeof data.rig === "object") {
    const id = typeof data.rig.manifestAssetId === "string" ? data.rig.manifestAssetId : "";
    const name = typeof data.rig.manifest?.name === "string" ? data.rig.manifest.name : "";

    if (id) { return t("characters.rig.statusManifest", { name: name || id, id, },); }
  }

  return t("characters.rig.statusNone",);
}

function sanitizeFileNamePart(value: string,): string {
  const safe = value.replace(/[^a-zA-Z0-9._-]+/g, "-",).replace(/^-+|-+$/g, "",);
  return safe || "unknown";
}

function rigSection(): HTMLElement | null {
  return document.getElementById("char-rig-section",);
}

function rigIsReady(): boolean {
  const section = rigSection();
  if (!section) { return false; }
  const id = section.dataset.rigManifestAssetId ?? "";
  const status = section.dataset.rigStatus ?? (id ? "ok" : "missing");
  return Boolean(id,) && status === "ok";
}

function syncRigActionButtons(status: RigStatusLike, manifestAssetId: string,): void {
  const section = rigSection();
  if (section) {
    section.dataset.rigManifestAssetId = manifestAssetId;
    section.dataset.rigStatus = status;
  }

  const ready = Boolean(manifestAssetId,) && status === "ok";
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-rig-action="needs-rig"]',)) {
    btn.disabled = !ready;
  }
}

function setRigStatusText(text: string,): void {
  const status = document.getElementById("char-rig-status",);
  if (status) { status.textContent = text; }
}

function ensureRigReady(): boolean {
  if (rigIsReady()) { return true; }
  showToast("error", t("characters.rig.attachValidManifestFirst",),);
  return false;
}

async function fetchRig(actorId: string,): Promise<RigGetLike> {
  const res = await feFetch(`/api/v1/actors/${actorId}/rig`,);
  const data: unknown = await safeResponseJson(res,);
  if (!res.ok || !data || typeof data !== "object") {
    throw new Error(errorMessage(data, t("characters.rig.loadFailed",),),);
  }

  return data as RigGetLike;
}

function loadImage(url: string,): Promise<HTMLImageElement> {
  const { promise, resolve, reject, } = Promise.withResolvers<HTMLImageElement>();
  const img = new Image();
  img.onload = () => resolve(img,);
  img.onerror = () => reject(new Error(t("characters.rig.imageLoadFailed", { url, },),),);
  img.src = url;
  return promise;
}

async function renderRigToCanvas(actorId: string,): Promise<{ canvas: HTMLCanvasElement; manifestAssetId: string }> {
  const data = await fetchRig(actorId,);
  if (data.rigStatus === "invalid") {
    const reason = typeof data.rigError === "string" && data.rigError
      ? data.rigError
      : t("characters.rig.statusUnknownError",);

    setRigStatusText(rigStatusText(data,),);
    throw new Error(t("characters.rig.statusInvalid", { reason, },),);
  }

  const rig = data.rig;
  const manifest = rig?.manifest;
  if (!manifest) { throw new Error(t("characters.rig.noRigManifestAttached",),); }
  const validManifest = manifest as RigManifestV1; // server-validated on attach
  const parts = Array.isArray(manifest.parts,) ? resolveRigParts(validManifest,) : [];
  const base = manifest.baseSize && typeof manifest.baseSize === "object" ? manifest.baseSize : {};
  const w = Number(base.w,) > 0 ? Number(base.w,) : 512;
  const h = Number(base.h,) > 0 ? Number(base.h,) : 512;
  const canvas = document.getElementById("char-rig-preview",) as HTMLCanvasElement | null;
  if (!canvas) { throw new Error(t("characters.rig.previewCanvasMissing",),); }
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d",);
  if (!ctx) { throw new Error(t("characters.rig.canvasUnavailable",),); }
  ctx.clearRect(0, 0, w, h,);
  for (const part of parts) {
    const img = await loadImage(`/api/v1/assets/${encodeURIComponent(part.assetId,)}/raw`,);
    ctx.drawImage(img, part.x, part.y,);
  }

  canvas.style.display = "block";
  setRigStatusText(rigStatusText(data,),);
  return { canvas, manifestAssetId: String(rig.manifestAssetId ?? "",), };
}

globalThis.attachRigManifest = function(actorId: string,) {
  globalThis.openAssetPicker({
    accept: "other",
    title: t("common.chooseFromGallery",),
    onSelect: async (asset: { id: string; filename?: string; assetType?: string },) => {
      try {
        const name = typeof asset.filename === "string" ? asset.filename : "";
        if (name && !name.toLowerCase().endsWith(".json",)) {
          showToast("error", t("characters.rig.pickJsonManifest",),);
          return;
        }

        const probeRes = await feFetch(`/api/v1/assets/${encodeURIComponent(asset.id,)}/raw`,);
        const probeData: unknown = await safeResponseJson(probeRes,);
        let version: unknown;
        if (probeData && typeof probeData === "object" && "version" in probeData) {
          version = probeData.version;
        }

        if (!probeRes.ok || version !== "rig-manifest/v1") {
          showToast("error", t("characters.rig.invalidManifest",),);
          return;
        }

        const res = await feFetch(`/api/v1/actors/${actorId}/rig`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ manifestAssetId: asset.id, },),
        },);

        const data: unknown = await safeResponseJson(res,);
        if (!res.ok || !data || typeof data !== "object") {
          showToast("error", errorMessage(data, t("characters.rig.attachFailedStatus", { status: res.status, },),),);
          return;
        }

        let manifestId = asset.id;
        if ("rig" in data) {
          const rigValue = data.rig;
          if (
            rigValue && typeof rigValue === "object" && "manifestAssetId" in rigValue &&
            typeof rigValue.manifestAssetId === "string"
          ) {
            manifestId = rigValue.manifestAssetId;
          }
        }

        syncRigActionButtons("ok", manifestId,);
        setRigStatusText(`Manifest: ${asset.filename || manifestId} (${manifestId})`,);
        showToast("success", t("characters.rig.attached",),);
      } catch (err) {
        showToast("error", err instanceof Error ? err.message : t("characters.rig.attachFailed",),);
      }
    },
  },);
};

globalThis.detachRigManifest = async function(actorId: string,) {
  try {
    const res = await feFetch(`/api/v1/actors/${actorId}/rig`, { method: "DELETE", },);
    if (!res.ok && res.status !== 204) {
      const data: unknown = await safeResponseJson(res,);
      showToast("error", errorMessage(data, t("characters.rig.detachFailed",),),);
      return;
    }

    syncRigActionButtons("missing", "",);
    setRigStatusText(t("characters.rig.statusNone",),);
    const canvas = document.getElementById("char-rig-preview",) as HTMLCanvasElement | null;
    if (canvas) {
      const ctx = canvas.getContext("2d",);
      if (ctx) { ctx.clearRect(0, 0, canvas.width, canvas.height,); }
      canvas.style.display = "none";
    }

    showToast("success", t("characters.rig.detached",),);
  } catch (err) {
    showToast("error", err instanceof Error ? err.message : t("characters.rig.detachFailed",),);
  }
};

globalThis.refreshRigStatus = async function(actorId: string,) {
  try {
    const data = await fetchRig(actorId,);
    setRigStatusText(rigStatusText(data,),);
    const status: RigStatusLike = data.rigStatus ?? "missing";
    const id = status === "ok"
      ? String(data.rig?.manifestAssetId ?? "",)
      : (status === "invalid" && typeof data.manifestAssetId === "string" ? data.manifestAssetId : "");

    syncRigActionButtons(status, id,);
  } catch {
    // fail-soft: server-rendered status remains
  }
};

globalThis.previewRigManifest = async function(actorId: string,) {
  try {
    if (!ensureRigReady()) { return; }
    await renderRigToCanvas(actorId,);
    showToast("success", t("characters.rig.previewRendered",),);
  } catch (err) {
    showToast("error", err instanceof Error ? err.message : t("characters.rig.previewFailed",),);
  }
};

globalThis.useRigAsAvatar = async function(actorId: string,) {
  try {
    if (!ensureRigReady()) { return; }
    const { canvas, } = await renderRigToCanvas(actorId,);
    const blobPromise = Promise.withResolvers<Blob | null>();
    canvas.toBlob(blobPromise.resolve, "image/png",);
    const blob = await blobPromise.promise;
    if (!blob) { throw new Error(t("characters.rig.renderAvatarFailed",),); }
    const form = new FormData();
    form.append("file", blob, `rig-avatar-${sanitizeFileNamePart(actorId,)}.png`,);
    const res = await feFetch("/api/v1/assets", { method: "POST", body: form, },);
    const data: unknown = await safeResponseJson(res,);
    if (!res.ok || !data || typeof data !== "object" || typeof (data as { id?: unknown }).id !== "string") {
      throw new Error(errorMessage(data, t("characters.rig.uploadAvatarFailed",),),);
    }

    const id = (data as { id: string }).id;
    const hidden = document.querySelector<HTMLInputElement>("#char-avatar-id",);
    if (hidden) { hidden.value = id; }
    const preview = document.querySelector("#avatar-preview",);
    if (preview) {
      // eslint-disable-next-line no-restricted-syntax -- id escaped; static markup otherwise
      preview.innerHTML = `<img src="/api/v1/assets/${
        escapeHtml(id,)
      }/thumb" style="width:100%;height:100%;object-fit:cover" alt="Avatar" />`;
    }

    showToast("success", t("characters.rig.avatarReady",),);
  } catch (err) {
    showToast("error", err instanceof Error ? err.message : t("characters.rig.useAsAvatarFailed",),);
  }
};

globalThis.saveRigAsEmotionAvatar = async function(actorId: string,) {
  try {
    if (!ensureRigReady()) { return; }
    const emotion = document.querySelector<HTMLSelectElement>("#char-rig-emotion",)?.value || "neutral";
    const { canvas, } = await renderRigToCanvas(actorId,);
    const blobPromise = Promise.withResolvers<Blob | null>();
    canvas.toBlob(blobPromise.resolve, "image/png",);
    const blob = await blobPromise.promise;
    if (!blob) { throw new Error(t("characters.rig.renderAvatarFailed",),); }
    const form = new FormData();
    form.append("file", blob, `rig-emotion-${sanitizeFileNamePart(actorId,)}-${sanitizeFileNamePart(emotion,)}.png`,);
    const uploadRes = await feFetch("/api/v1/assets", { method: "POST", body: form, },);
    const uploadData: unknown = await safeResponseJson(uploadRes,);
    if (
      !uploadRes.ok || !uploadData || typeof uploadData !== "object" ||
      typeof (uploadData as { id?: unknown }).id !== "string"
    ) {
      throw new Error(errorMessage(uploadData, t("characters.rig.uploadAvatarFailed",),),);
    }

    const imageUrl = (uploadData as { id: string }).id;
    const createRes = await feFetch(`/api/v1/actors/${actorId}/avatars`, {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: jsonBody({ image_url: imageUrl, emotion, },),
    },);

    const createData: unknown = await safeResponseJson(createRes,);
    if (!createRes.ok) {
      throw new Error(errorMessage(createData, t("characters.rig.saveEmotionFailed",),),);
    }

    showToast("success", t("characters.rig.emotionSaved", { emotion, },),);
    globalThis.dispatchEvent(new CustomEvent("emotion-avatars:refresh", { detail: { actorId, }, },),);
  } catch (err) {
    showToast("error", err instanceof Error ? err.message : t("characters.rig.saveEmotionFailed",),);
  }
};

globalThis.downloadRigPng = async function(actorId: string,) {
  try {
    if (!ensureRigReady()) { return; }
    const { canvas, } = await renderRigToCanvas(actorId,);
    const blobPromise = Promise.withResolvers<Blob | null>();
    canvas.toBlob(blobPromise.resolve, "image/png",);
    const blob = await blobPromise.promise;
    if (!blob) { throw new Error(t("characters.rig.renderImageFailed",),); }
    const url = URL.createObjectURL(blob,);
    const a = document.createElement("a",);
    a.href = url;
    a.download = `rig-avatar-${sanitizeFileNamePart(actorId,)}.png`;
    document.body.append(a,);
    a.click();
    a.remove();
    URL.revokeObjectURL(url,);
    showToast("success", t("characters.rig.pngDownloaded",),);
  } catch (err) {
    showToast("error", err instanceof Error ? err.message : t("characters.rig.downloadPngFailed",),);
  }
};
