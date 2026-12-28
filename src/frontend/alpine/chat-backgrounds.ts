// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Chat backgrounds (location sync) — panel ─────────────────
//
// Shows the chat's current background and lets the user pick from the
// background catalog. The backend auto-syncs the background whenever the
// chat's `current_location_id` changes (location→background resolution), so
// calling loadBackground() after a location change reflects the switch.
import { safeResponseJson, } from "../../utils";
import { prefersReducedMotion, } from "../effects/text-fx";
import { preloadImage, } from "../vn/image-preloader";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { type ImageGenOptionsState, mergeImageGenOptions, } from "./image-gen-options";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";
import type { ChatState, } from "./types";

const log = rootLog.child({ module: "chat-backgrounds", },);

/** Fade-out duration before the preloaded URL is swapped in; matches app.css. */
const BACKGROUND_FADE_MS = 200;

/** Types the backend knows (src/routes/chat-backgrounds/shared.ts); anything else falls back to static styling. */
const KNOWN_BACKGROUND_TYPES: Record<string, true> = {
  static: true,
  animated: true,
  parallax: true,
  particle: true,
  video: true,
};

/** */
export interface ChatBackgroundRow {
  id: string;
  name: string;
  type: string;
  location_id: string | null;
  asset_id: string | null;
  config: string | null;
  priority: number;
}

/** Transient crossfade flag bound by `.chat-background-backdrop-fading`. */
export interface ChatBackgroundBackdropState {
  _backgroundFading: boolean;
}

/**
 * Raw-asset URL for a background row, or null when no asset is assigned.
 * @param row
 * @returns raw-asset URL or null
 */
function backgroundAssetUrl(row: ChatBackgroundRow | null,): string | null {
  const assetId = row?.asset_id ?? null;
  return assetId ? `/api/v1/assets/${assetId}/raw` : null;
}

/**
 * Preload the next background image (error tolerant), then apply it. Swapping
 * one image for another fades the backdrop out and back in; reduced motion
 * swaps instantly. Bails out when `stillCurrent` turns false mid-wait.
 * @param ctx
 * @param next
 * @param stillCurrent
 */
async function swapBackground(
  ctx: ChatState & ChatBackgroundBackdropState,
  next: ChatBackgroundRow | null,
  stillCurrent: () => boolean,
): Promise<void> {
  const nextUrl = backgroundAssetUrl(next,);
  const currentUrl = ctx.backgroundImageUrl();
  if (nextUrl && nextUrl !== currentUrl) {
    // preloadImage resolves on load, error, or timeout — the swap still applies.
    await preloadImage(nextUrl,);
    if (!stillCurrent()) { return; }
  }

  const crossfade = nextUrl !== null && currentUrl !== null && nextUrl !== currentUrl &&
    !prefersReducedMotion();

  if (!crossfade) {
    ctx._background = next;
    return;
  }

  ctx._backgroundFading = true;
  const { promise, resolve, } = Promise.withResolvers<void>();
  globalThis.setTimeout(resolve, BACKGROUND_FADE_MS,);
  await promise;
  if (!stillCurrent()) {
    ctx._backgroundFading = false;
    return;
  }

  ctx._background = next;
  ctx._backgroundFading = false;
}

export const chatBackgrounds:
  & Partial<ChatState>
  & ThisType<ChatState & ChatBackgroundBackdropState>
  & ChatBackgroundBackdropState
  & { backgroundType(): string | null } = {
    _background: null as ChatBackgroundRow | null,
    _backgroundFading: false,
    _backgrounds: [] as ChatBackgroundRow[],
    _backgroundsLoading: false,
    _backgroundsOpen: false,
    _backgroundPrompt: "",
    _backgroundGenerating: false,

    /**
     * Raw-asset URL for the chat's current background. Derived from reactive
     * `_background`, so Alpine re-evaluates bindings when a background is
     * loaded, changed, or cleared.
     * @returns {string | null}
     */
    backgroundImageUrl() {
      return backgroundAssetUrl(this._background,);
    },

    /**
     * Whitelisted type for the backdrop's data attribute. Unknown types and
     * unassigned backgrounds return null so Alpine omits the attribute and
     * CSS falls back to the static treatment.
     * @returns {string | null}
     */
    backgroundType() {
      const type = this._background?.type;
      return type && KNOWN_BACKGROUND_TYPES[type] ? type : null;
    },

    /**
     * @returns {void}
     */
    toggleBackgroundPanel() {
      this._backgroundsOpen = !this._backgroundsOpen;
      if (this._backgroundsOpen && this.activeChat) {
        this.loadBackgrounds();
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async loadBackground() {
      const chatId = this.activeChat;
      if (!chatId) { return; }
      try {
        const res = await apiFetch(`/api/v1/chats/${chatId}/background`,);
        if (!res.ok) { return; }
        const body = await safeResponseJson(res,) as any;
        if (body === null) { throw new Error("Malformed JSON response",); }
        // Stale-response guard: the user switched chats while this fetch was in flight.
        if (this.activeChat !== chatId) { return; }
        await swapBackground(
          this,
          (body.data as ChatBackgroundRow | null) ?? null,
          () => this.activeChat === chatId,
        );
      } catch (error) {
        if (this.activeChat !== chatId) { return; }
        log.warn("loadBackground failed", { error: String(error,), },);
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async loadBackgrounds() {
      const chatId = this.activeChat;
      if (!chatId) { return; }
      this._backgroundsLoading = true;
      try {
        const res = await apiFetch("/api/v1/backgrounds",);
        if (res.ok) {
          // Load the chat's assignment as well so a stale cached background is
          // refreshed (important after a location change auto-sync).
          const body = await safeResponseJson(res,) as any;
          if (body === null) { throw new Error("Malformed JSON response",); }
          // Stale-response guard: the user switched chats while this fetch was in flight.
          if (this.activeChat !== chatId) { return; }
          this._backgrounds = (body.data as ChatBackgroundRow[]) || [];
        }

        if (this.activeChat !== chatId) { return; }
        await this.loadBackground();
      } catch (error) {
        if (this.activeChat !== chatId) { return; }
        log.warn("loadBackgrounds failed", { error: String(error,), },);
      }

      if (this.activeChat === chatId) { this._backgroundsLoading = false; }
    },

    /**
     * @param {string} backgroundId
     * @returns {Promise<void>}
     */
    async setBackground(backgroundId: string,) {
      const chatId = this.activeChat;
      if (!chatId) { return; }
      try {
        const res = await apiFetch(`/api/v1/chats/${chatId}/background`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ backgroundId, },),
        },);

        if (res.ok) {
          const body = await safeResponseJson(res,) as any;
          if (this.activeChat !== chatId) { return; }
          if (body === null) { throw new Error("Malformed JSON response",); }
          await swapBackground(
            this,
            (body.data as ChatBackgroundRow | null) ?? null,
            () => this.activeChat === chatId,
          );
        }
      } catch (error) {
        if (this.activeChat !== chatId) { return; }
        log.warn("setBackground failed", { error: String(error,), },);
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async removeBackground() {
      const chatId = this.activeChat;
      if (!chatId) { return; }
      try {
        const res = await apiFetch(`/api/v1/chats/${chatId}/background`, { method: "DELETE", },);
        if (res.ok && this.activeChat === chatId) { this._background = null; }
      } catch (error) {
        if (this.activeChat !== chatId) { return; }
        log.warn("removeBackground failed", { error: String(error,), },);
      }
    },

    /**
     * Generate a backdrop with the configured image engine and set it as the
     * chat background. The backend binds the first persisted image when
     * `setAsChatBackground` is set.
     * @returns {Promise<void>}
     */
    async generateBackgroundFromPrompt() {
      const chatId = this.activeChat;
      if (!chatId) { return; }
      if (this._backgroundGenerating) { return; }
      const prompt = this._backgroundPrompt.trim();
      if (!prompt) {
        this.$dispatch?.("show-toast", {
          type: "warning",
          message: t("toasts.backgroundPromptRequired",),
        },);

        return;
      }

      this._backgroundGenerating = true;
      try {
        const res = await apiFetch("/api/v1/generation/image", {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody(
            mergeImageGenOptions(
              { chatId, prompt, setAsChatBackground: true, },
              (this as ChatState & Partial<ImageGenOptionsState>)._imageGenOptions ?? {},
            ),
          ),
        },);

        if (this.activeChat !== chatId) { return; }
        if (res.ok) {
          this._backgroundPrompt = "";
          await this.loadBackground();
          if (this.activeChat !== chatId) { return; }
          await this.loadBackgrounds();
          if (this.activeChat !== chatId) { return; }
          this.$dispatch?.("show-toast", { type: "info", message: t("toasts.backgroundGenerated",), },);
        } else if (res.status === 501) {
          this.$dispatch?.("show-toast", {
            type: "info",
            message: t("toasts.imageGenerationNotConfigured",),
          },);
        } else {
          const err = await safeResponseJson(res,) as any;
          if (err === null) { throw new Error("Malformed JSON response",); }
          if (this.activeChat !== chatId) { return; }
          this.$dispatch?.("show-toast", {
            type: "error",
            message: err.error || t("toasts.failedGenerateBackground",),
          },);
        }
      } catch {
        if (this.activeChat !== chatId) { return; }
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkError",), },);
      } finally {
        if (this.activeChat === chatId) { this._backgroundGenerating = false; }
      }
    },
  };
