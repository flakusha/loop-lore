// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Chat backgrounds (location sync) — panel ─────────────────
//
// Shows the chat's current background and lets the user pick from the
// background catalog. The backend auto-syncs the background whenever the
// chat's `current_location_id` changes (location→background resolution), so
// calling loadBackground() after a location change reflects the switch.
import { safeResponseJson, } from "../../utils";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { type ImageGenOptionsState, mergeImageGenOptions, } from "./image-gen-options";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";
import type { ChatState, } from "./types";

const log = rootLog.child({ module: "chat-backgrounds", },);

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

export const chatBackgrounds:
  & Partial<ChatState>
  & ThisType<ChatState>
  & { backgroundType(): string | null } = {
    _background: null as ChatBackgroundRow | null,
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
      const assetId = this._background?.asset_id ?? null;
      return assetId ? `/api/v1/assets/${assetId}/raw` : null;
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
        this._background = (body.data as ChatBackgroundRow | null) ?? null;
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
      if (!this.activeChat) { return; }
      try {
        const res = await apiFetch(`/api/v1/chats/${this.activeChat}/background`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ backgroundId, },),
        },);

        if (res.ok) {
          const body = await safeResponseJson(res,) as any;
          if (body === null) { throw new Error("Malformed JSON response",); }
          this._background = (body.data as ChatBackgroundRow | null) ?? null;
        }
      } catch (error) {
        log.warn("setBackground failed", { error: String(error,), },);
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async removeBackground() {
      if (!this.activeChat) { return; }
      try {
        const res = await apiFetch(`/api/v1/chats/${this.activeChat}/background`, { method: "DELETE", },);
        if (res.ok) { this._background = null; }
      } catch (error) {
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
      if (!this.activeChat) { return; }
      if (this._backgroundGenerating) { return; }
      const prompt = this._backgroundPrompt.trim();
      if (!prompt) {
        this.$dispatch?.("show-toast", {
          type: "warning",
          message: "Enter a prompt to generate a background.",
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
              { chatId: this.activeChat, prompt, setAsChatBackground: true, },
              (this as ChatState & Partial<ImageGenOptionsState>)._imageGenOptions ?? {},
            ),
          ),
        },);

        if (res.ok) {
          this._backgroundPrompt = "";
          await this.loadBackground();
          await this.loadBackgrounds();
          this.$dispatch?.("show-toast", { type: "info", message: "Background generated.", },);
        } else if (res.status === 501) {
          this.$dispatch?.("show-toast", {
            type: "info",
            message: t("toasts.imageGenerationNotConfigured",),
          },);
        } else {
          const err = await safeResponseJson(res,) as any;
          if (err === null) { throw new Error("Malformed JSON response",); }
          this.$dispatch?.("show-toast", {
            type: "error",
            message: err.error || "Failed to generate background.",
          },);
        }
      } catch {
        this.$dispatch?.("show-toast", { type: "error", message: "Network error generating background.", },);
      } finally {
        this._backgroundGenerating = false;
      }
    },
  };
