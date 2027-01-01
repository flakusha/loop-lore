// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Alpine.js Single Entry Point — ALL init in one bundle.
 *
 * This file replaces vendor.ts + app.ts to avoid the multi-bundle Alpine
 * module-copy problem. Every Alpine store, component, plugin, and htmx
 * extension is registered here BEFORE Alpine.start().
 *
 * Other bundles (pages.js, chat-vendor.js) access state via globalThis only —
 * they never import Alpine directly.
 */

// ── 1. Framework imports ────────────────────────────────────────
import morph from "@alpinejs/morph";
import Alpine from "alpinejs";
import htmx from "htmx.org";

// ── 7. Alpine stores ────────────────────────────────────────────
import { initAlpineStores, } from "./stores";

// ── 8. Alpine components (x-data functions on globalThis) ───────
// Each import registers a globalThis.* function that Alpine picks up as x-data.
import "./alpine/index";
import "./alpine/game-canvas";
import "./alpine/remote-media-room";
import { registerFocusDirectives, } from "./alpine/focus";

// ── 9. UI utilities (sidebar, toast, modal) ─────────────────────
import "./ui";

// ── 10. Asset preview global (openAssetPreview for embedded gallery grids) ──
import "./asset-preview";
// ── 10a. TASK-001: centered asset preview modal + avatar centerer ──
import "./components/asset-preview-modal";
import "./components/asset-picker";
import "./components/avatar-centerer";
// ── 10b. TASK-023: 3D view mode switcher (orbit/first-person/cinematic) ──
import "./scene/view-mode";
// ── 10c. TASK-025: text effects (shake / glow / typewriter / fade) ──
import { toDate, } from "../utils/date";
import { applyFx, isFxActive, prefersReducedMotion, } from "./effects/text-fx";
// ── 10e. Open-in-$EDITOR links (approach A, epic-browser-editor-support) ──
import { enhanceOpenInEditorLinks, } from "./open-in-editor";
// ── 10f. Browser PTY terminal panel (approach B, epic-browser-editor-support) ──
// Lazy-loads @xterm/xterm on first open; upgrades approach-A anchors when
// web.terminal.enabled.
import "./terminal-panel";
// ── 10g. Service-worker registration (TASK-pwa-cached-shell slice 1) ──
// Side-effect module: registers /sw.js on window load; CSP worker-src 'self'
// already allows the worker script.
import "./pwa/register";
// ── 10d. TASK-text-effects-overlays: emotion triggers + status/badge overlays ──
import {
  applyEmotionFx,
  conditionIconsHtml,
  emotionFx,
  emotionFxClass,
  locationBadgeHtml,
  statusBarHtml,
  timeBadgeHtml,
} from "./effects/overlays";

// ── 2. Expose on globalThis ─────────────────────────────────────
const g = globalThis as Record<string, unknown>;
g.htmx = htmx;
g.Alpine = Alpine;
registerFocusDirectives(Alpine,);
// TASK-025: text effects reachable as window.applyFx / window.isFxActive.
g.applyFx = applyFx;
g.isFxActive = isFxActive;
g.prefersReducedMotion = prefersReducedMotion;
// TASK-text-effects-overlays: emotion triggers + overlay builders for templates.
g.emotionFx = emotionFx;
g.emotionFxClass = emotionFxClass;
g.applyEmotionFx = applyEmotionFx;
g.statusBarHtml = statusBarHtml;
g.conditionIconsHtml = conditionIconsHtml;
g.locationBadgeHtml = locationBadgeHtml;
g.timeBadgeHtml = timeBadgeHtml;

// ── 3. Alpine plugins ───────────────────────────────────────────
Alpine.plugin(morph,);

// ── 4. htmx config ──────────────────────────────────────────────
// Preserve htmx 2.x implicit inheritance behavior during migration.
htmx.config.implicitInheritance = true;
// Preserve htmx 2.x no-swap-on-error behavior.
htmx.config.noSwap = [204, 304, "4xx", "5xx",] as any;
// Guard htmx 4 internal null-detail crash: normalize null detail to {}.
const __origHtmxTrigger = htmx.trigger.bind(htmx,);
htmx.trigger = function(on: string | Element, eventName: string, detail?: unknown, bubbles?: boolean,) {
  if (detail == null) {
    detail = {};
  }

  return __origHtmxTrigger(on, eventName, detail, bubbles,);
};

// ── 5. Alpine magic: $t (i18n) ──────────────────────────────────
Alpine.magic("t", (el: HTMLElement,) => {
  const resolve = (key: string,): string => {
    const appData = Alpine.$data(el,);
    if (appData?.localeStrings) {
      const keys = key.split(".",);
      let value: unknown = appData.localeStrings;
      for (const k of keys) { value = (value as Record<string, unknown>)?.[k]; }
      if (typeof value === "string") { return value; }
    }

    const globalStrings = g.__localeStrings as Record<string, unknown> | undefined;
    if (globalStrings) {
      const keys = key.split(".",);
      let value: unknown = globalStrings;
      for (const k of keys) { value = (value as Record<string, unknown>)?.[k]; }
      if (typeof value === "string") { return value; }
    }

    return key;
  };

  return resolve;
},);

// ── 5b. Client-side dates (<time data-client-date>) ───────────────
// Server emits machine-readable ISO in <time datetime>; the browser renders
// the viewer's own locale/zone. Runs on load + after every htmx swap.
function hydrateClientDates(root: ParentNode = document,): void {
  const els: Element[] = [];
  if (root instanceof Element && root.matches("time[data-client-date]",)) { els.push(root,); }
  for (const el of root.querySelectorAll("time[data-client-date]",)) { els.push(el,); }
  for (const el of els) {
    const iso = el.getAttribute("datetime",);
    if (!iso) { continue; }
    const d = toDate(iso,);
    if (Number.isNaN(d.getTime(),)) { continue; }
    el.textContent = el.getAttribute("data-client-date",) === "datetime"
      ? d.toLocaleString()
      : d.toLocaleDateString();
  }
}

g.hydrateClientDates = hydrateClientDates;

// ── 5c. Open-in-$EDITOR links (approach A, epic-browser-editor-support) ──
// Hydrates a[data-editor-path] anchors against the __EDITOR__ /
// __EDITOR_FILE_ROOT__ globals the layout bootstrap seeds. Same load +
// after-swap cadence as hydrateClientDates.
document.addEventListener("DOMContentLoaded", () => {
  hydrateClientDates();
  enhanceOpenInEditorLinks();
},);

document.addEventListener("htmx:after:swap", (e: Event,) => {
  // htmx 2 dispatches { ctx } where ctx.target is the swapped element; e.target
  // is the still-connected source element. Hydrate both subtrees — each call
  // is a scoped querySelectorAll, so over-coverage costs one extra scan.
  const detail = (e as CustomEvent<{ ctx?: { target?: Element } }>).detail;
  const swappedTarget = detail?.ctx?.target;
  const swappedRoots = [
    e.target instanceof Element ? e.target : null,
    swappedTarget instanceof Element && swappedTarget !== e.target ? swappedTarget : null,
  ];

  for (const swapped of swappedRoots) {
    if (!swapped) { continue; }
    hydrateClientDates(swapped,);
    enhanceOpenInEditorLinks(swapped,);
  }
},);

// ── 6. htmx extensions (CJS side-effects) ───────────────────────

require("htmx.org/dist/ext/hx-alpine-compat.js",);

require("htmx.org/dist/ext/hx-sse.js",);
initAlpineStores();

// ── 12. Start Alpine (after all registrations) ──────────────────
document.addEventListener("DOMContentLoaded", () => Alpine.start(),);
