// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── New Chat page: actor search, participant selection, form ──
import { safeResponseJson, } from "../../../utils";
import { $, } from "../../dom";
import { feFetch, } from "../../fe-fetch";
import { applyEntryVariant, } from "./entry-point";
import { bindMemoryHandlers, } from "./memory";
import { bindSelectionHandlers, updateGreetingPicker, } from "./selection";
import { createCtx, hasValidationHarness, type NewChatCtx, } from "./state";
import { bindSubmitHandler, } from "./submit";

/**
 * Only the RPG variants bind a chat to a world and location
 * (epic-chat-variants-taxonomy). Every other variant is world-agnostic.
 */
const WORLD_REQUIRED_VARIANTS = new Set(["rpg", "rpg_group",],);

/**
 * htmx:after:init can fire for several nodes of one swap, re-triggering the
 * page loader while a previous run is still awaiting its fetches. A late
 * re-entry rebuilds the world select and wipes the user's picked world, so
 * only one load may run per mounted form. The guard is keyed to the mounted
 * form: a genuine swap to a fresh form starts a new load, while a stale run
 * bails out before touching the new DOM.
 */
let activeLoadForm: HTMLFormElement | null = null;

globalThis.loadNewChatPage = async function(): Promise<void> {
  const form = $<HTMLFormElement>("#create-chat-form",);
  if (activeLoadForm === form) { return; }
  activeLoadForm = form;
  try {
    await loadNewChatPageInner(form,);
  } finally {
    if (activeLoadForm === form) { activeLoadForm = null; }
  }
};

/**
 * Fetch page data, populate selects, and bind handlers for the form.
 * @param form - the mounted form this load owns
 */
async function loadNewChatPageInner(form: HTMLFormElement | null,): Promise<void> {
  // A swap that mounts a fresh form starts a new load; this stale run must
  // not continue mutating shared DOM after its next await.
  const isStale = (): boolean => activeLoadForm !== form;
  const ctx: NewChatCtx = createCtx();

  // Bind submit before any await: a stalled fetch in this loader must never
  // leave the form without its submit handler, which would turn the button
  // into a silent native submit (no POST, no error).
  ctx.form = form;
  bindSubmitHandler(ctx,);

  try {
    const res = await feFetch("/api/v1/actors?pageSize=200",);
    const data = await safeResponseJson(res,) as any;
    if (data === null) { throw new Error("Malformed JSON response",); }
    ctx.actors = data.data || [];
  } catch {
    /* ignore */
  }

  if (isStale()) { return; }

  // ── Chat setup templates: load + pre-fill key mechanics ─────
  try {
    const res = await feFetch("/api/v1/chat-setup-templates",);
    if (res.ok) {
      const parsed = await safeResponseJson(res,) as any;
      if (parsed === null) { throw new Error("Malformed JSON response",); }
      ctx.templates = parsed as typeof ctx.templates;
    }
  } catch {
    /* ignore */
  }

  if (isStale()) { return; }

  // ── Worlds: load for the world picker (fine-tune override) ─────
  let worlds: { id: string; name: string }[] = [];
  try {
    const res = await feFetch("/api/v1/worlds?pageSize=100",);
    if (res.ok) {
      const body = (await safeResponseJson(res,)) as ({ data?: { id: string; name: string }[] }) | null;
      if (body === null) { throw new Error("Malformed JSON response",); }
      if (Array.isArray(body.data,)) { worlds = body.data; }
    }
  } catch {
    /* ignore */
  }

  if (isStale()) { return; }

  ctx.templateSelect = $<HTMLSelectElement>("#chat-template",);
  // Guard the empty option so htmx re-entry doesn't stack template duplicates.
  const templateEmpty = ctx.templateSelect?.querySelector("option",) ?? null;
  if (ctx.templateSelect && ctx.templates.length > 0) {
    ctx.templateSelect.replaceChildren();
    if (templateEmpty) { ctx.templateSelect.append(templateEmpty,); }
    for (const t of ctx.templates) {
      const opt = document.createElement("option",);
      opt.value = t.id;
      opt.textContent = t.name;
      if (t.description) { opt.title = t.description; }
      ctx.templateSelect.append(opt,);
    }

    ctx.templateFeaturesGroup = $<HTMLElement>("#template-features",);
    ctx.templateFeaturesList = $<HTMLElement>("#template-features-list",);
    ctx.fineTuneGroup = $<HTMLElement>("#fine-tune-group",);
    ctx.turnStrategySelect = $<HTMLSelectElement>("#chat-turn-strategy",);
    ctx.worldSelect = $<HTMLSelectElement>("#chat-world",);
    ctx.visibilitySelect = $<HTMLSelectElement>("#chat-visibility",);
    ctx.visualNovelCheckbox = $<HTMLInputElement>("#chat-visual-novel",);

    const renderTemplate = (id: string,) => {
      const t = ctx.templates.find((x,) => x.id === id) ?? null;
      const modeSelect = $<HTMLSelectElement>("#chat-mode",);

      // Pre-fill key mechanics from the template (fine-tune fields override).
      if (modeSelect && t?.mode) { modeSelect.value = t.mode; }
      if (ctx.turnStrategySelect) {
        ctx.turnStrategySelect.value = t?.turnStrategy ?? "";
      }

      if (ctx.worldSelect) {
        ctx.worldSelect.value = t?.worldId ?? "";
      }

      if (ctx.visibilitySelect) {
        ctx.visibilitySelect.value = t?.visibility ?? "";
      }

      if (ctx.visualNovelCheckbox) {
        ctx.visualNovelCheckbox.checked = t?.visualNovel === true;
      }

      // Feature list: re-render tags on every selection change.
      if (ctx.templateFeaturesList) {
        ctx.templateFeaturesList.replaceChildren();
        const features = t?.features ?? [];
        for (const feature of features) {
          const li = document.createElement("li",);
          li.textContent = feature;
          ctx.templateFeaturesList.append(li,);
        }

        ctx.templateFeaturesList.ariaBusy = "false";
      }

      if (ctx.templateFeaturesGroup) {
        ctx.templateFeaturesGroup.style.display = t && t.features.length > 0 ? "block" : "none";
      }

      if (ctx.fineTuneGroup) {
        ctx.fineTuneGroup.style.display = t ? "block" : "none";
      }
    };

    ctx.templateSelect.addEventListener("change", function() {
      renderTemplate(this.value,);
    },);
  }

  // ── World picker: populate + pre-fill, independent of template selection ──
  ctx.worldSelect ??= $<HTMLSelectElement>("#chat-world",);
  if (ctx.worldSelect) {
    // Rebuild from scratch: keep the static "use default" option so htmx
    // re-entry doesn't stack duplicates.
    const def = ctx.worldSelect.querySelector("option",);
    ctx.worldSelect.replaceChildren();
    if (def) { ctx.worldSelect.append(def,); }
    for (const w of worlds) {
      const opt = document.createElement("option",);
      opt.value = w.id;
      opt.textContent = w.name;
      ctx.worldSelect.append(opt,);
    }
  }

  try {
    const res = await feFetch("/api/v1/personas",);
    const personas = await safeResponseJson(res,) as any;
    if (personas === null) { throw new Error("Malformed JSON response",); }
    const personaSelect = $<HTMLSelectElement>("#persona-select",);
    if (personaSelect && Array.isArray(personas,)) {
      for (const p of personas) {
        const opt = document.createElement("option",);
        opt.value = p.id;
        opt.textContent = p.name;
        if (p.is_default === "default") { opt.selected = true; }
        personaSelect.append(opt,);
      }
    }
  } catch {
    /* ignore */
  }

  if (isStale()) { return; }

  ctx.searchInput = $<HTMLInputElement>("#participant-search",);
  ctx.resultsEl = $<HTMLElement>("#participant-results",);
  ctx.selectedEl = $<HTMLElement>("#selected-participants",);
  ctx.greetingGroup = $<HTMLElement>("#greeting-group",);
  ctx.greetingSelect = $<HTMLSelectElement>("#greeting-select",);
  ctx.chatType = $<HTMLSelectElement>("#chat-type",);
  ctx.variantSelect = $<HTMLSelectElement>("#chat-variant",);
  ctx.form = $<HTMLFormElement>("#create-chat-form",);

  if (!ctx.searchInput || !ctx.resultsEl || !ctx.selectedEl || !ctx.chatType || !ctx.form) { return; }

  // ── GM-guided story toggle ───────────────────────────────
  const gmGuidedGroup = $<HTMLElement>("#gm-guided-group",);
  const gmGuidedToggle = $<HTMLInputElement>("#gm-guided-toggle",);
  const modeSelect = $<HTMLSelectElement>("#chat-mode",);
  const syncGmGuidedVisibility = () => {
    if (gmGuidedGroup && modeSelect) {
      gmGuidedGroup.style.display = modeSelect.value === "story" ? "block" : "none";
    }
  };

  modeSelect?.addEventListener("change", syncGmGuidedVisibility,);
  syncGmGuidedVisibility();
  gmGuidedToggle?.addEventListener("change", function() {
    if (modeSelect && this.checked) { modeSelect.value = "story"; }
  },);

  // A variant chat is server-owned: the canonical triple replaces the form's
  // type/mode, and the RPG variants additionally require a world.
  const syncVariantControls = () => {
    if (!ctx.variantSelect) { return; }
    const isVariant = ctx.variantSelect.value !== "standard";
    if (ctx.chatType) { ctx.chatType.disabled = isVariant; }
    if (modeSelect) { modeSelect.disabled = isVariant; }
    if (ctx.worldSelect) {
      ctx.worldSelect.required = WORLD_REQUIRED_VARIANTS.has(ctx.variantSelect.value,);
    }

    const harnessGroup = $<HTMLElement>("#validation-harness-group",);
    if (harnessGroup) {
      harnessGroup.style.display = hasValidationHarness(ctx.variantSelect.value,)
        ? ""
        : "none";
    }
  };

  // Entry-point branch: `/views/new-chat?variant=<id>` from an origin surface
  // (Characters tab) preselects its taxonomy variant; the plain path stays
  // standard. The sync below applies the disabled/world-required state.
  applyEntryVariant(ctx.variantSelect, location.search,);

  ctx.variantSelect?.addEventListener("change", syncVariantControls,);
  syncVariantControls();

  ctx.impersonateGroup = $<HTMLElement>("#impersonate-group",);
  ctx.impersonateToggle = $<HTMLInputElement>("#impersonate-toggle",);
  ctx.memoryCarryGroup = $<HTMLElement>("#memory-carry-group",);
  ctx.memorySelectiveList = $<HTMLElement>("#memory-selective-list",);
  ctx.memoryCheckboxList = $<HTMLElement>("#memory-checkbox-list",);
  ctx.memoryCountLabel = $<HTMLElement>("#memory-count-label",);
  ctx.memoryTokenEstimate = $<HTMLElement>("#memory-token-estimate",);
  ctx.memoryTokenCount = $<HTMLElement>("#memory-token-count",);
  ctx.memorySelectAllBtn = $<HTMLButtonElement>("#memory-select-all-btn",);

  bindMemoryHandlers(ctx,);
  bindSelectionHandlers(ctx,);
  updateGreetingPicker(ctx,);
}
