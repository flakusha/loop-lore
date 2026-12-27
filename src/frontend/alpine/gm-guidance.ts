// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * GM Guidance — human Game Master narrative steering for story chats.
 *
 * Self-contained Alpine component (x-data="gmGuidance") holding the guidance
 * state and persistence. Kept separate from `chatSettings` to respect the
 * per-feature file-size budget; the settings modal nests this component inside
 * its GM Guidance section.
 *
 * Persists via `PUT /api/v1/chats/:id/gm-guidance` — a runtime-patchable
 * endpoint that is NOT subject to the online key-mechanic lock, so a GM can
 * steer an in-progress story.
 */

import { safeResponseJson, } from "../../utils";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, jsonParseOr, } from "./json";
import { log as rootLog, } from "./logger";
import type { GmConfig, GmGuidance, GmTurnPriority, } from "./types";

const log = rootLog.child({ module: "gm-guidance", },);

/** Resolve the active chat id from the global Alpine `chat` store. */
function activeChatId(): string | null {
  const alpine = (globalThis as { Alpine?: { store: (name: string,) => Record<string, unknown> } }).Alpine;
  const chat = alpine?.store("chat",) as { currentChat?: { id?: string } } | undefined;
  return chat?.currentChat?.id ?? null;
}

interface GmGuidanceComponent {
  $dispatch?: (event: string, detail?: unknown,) => void;
  $nextTick?: (callback?: () => void,) => Promise<void>;
  _storyMode: boolean;
  _gmGuidance: GmGuidance;
  _gmNewConstraint: string;
  _gmGuidanceLoading: boolean;
  _gmParticipants: { actor_id: string; name: string; display_name?: string; actor_type?: string }[];
  /** Loader sequence tokens so a stale response can never clobber newer state. */
  _gmInitToken: number;
  _gmParticipantsToken: number;
  init(): Promise<void>;
  loadGmParticipants(): Promise<void>;
  addGmConstraint(): void;
  removeGmConstraint(constraint: string,): void;
  setGmTurnPriority(actorId: string, level: GmTurnPriority,): void;
  applyGmGuidance(): Promise<void>;
  clearGmGuidance(): Promise<void>;
}

(globalThis as unknown as Record<string, unknown>).gmGuidance = function(): GmGuidanceComponent {
  const component: GmGuidanceComponent = {
    _storyMode: false,
    _gmGuidance: { constraints: [], turnPriority: {}, },
    _gmNewConstraint: "",
    _gmGuidanceLoading: false,
    _gmParticipants: [],
    _gmInitToken: 0,
    _gmParticipantsToken: 0,

    /** Load guidance + participants for the active chat. */
    /**
     * @returns {Promise<void>}
     */
    async init() {
      const chatId = activeChatId();
      if (!chatId) { return; }
      const token = ++this._gmInitToken;
      // A newer init (or a chat switch) supersedes this request's results.
      const stale = () => token !== this._gmInitToken || activeChatId() !== chatId;
      try {
        const res = await apiFetch(`/api/v1/chats/${chatId}`, { headers: { Accept: "application/json", }, },);
        if (stale()) { return; }
        if (!res.ok) { return; }
        const chat = (await safeResponseJson(res,)) as ({ gm_config?: string; mode?: string }) | null;
        if (stale()) { return; }
        if (chat === null) { throw new Error("Malformed JSON response",); }
        const config = jsonParseOr<GmConfig>(chat.gm_config ?? "{}", {},);
        this._storyMode = config.storyMode ?? false;
        this._gmGuidance = config.gmGuidance ?? { constraints: [], turnPriority: {}, };
        if (chat.mode === "story") {
          await this.loadGmParticipants();
        }
      } catch (error) {
        if (stale()) { return; }
        log.warn("Failed to load GM guidance", { error, },);
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async loadGmParticipants() {
      const chatId = activeChatId();
      if (!chatId) { return; }
      const token = ++this._gmParticipantsToken;
      try {
        const res = await apiFetch(`/api/v1/chats/${chatId}/participants`,);
        // A newer load (or a chat switch) supersedes this request's results.
        if (token !== this._gmParticipantsToken || activeChatId() !== chatId) { return; }
        if (res.ok) {
          const parsed = (await safeResponseJson(res,)) as
            | ({
              actor_id: string;
              name: string;
              display_name?: string;
              actor_type?: string;
            }[])
            | null;

          if (token !== this._gmParticipantsToken || activeChatId() !== chatId) { return; }
          if (parsed === null) { throw new Error("Malformed JSON response",); }
          this._gmParticipants = parsed;
        }
      } catch {
        /* ignore */
      }
    },

    /**
     * @returns {void}
     */
    addGmConstraint() {
      const c = this._gmNewConstraint.trim();
      if (!c) { return; }
      if (!this._gmGuidance.constraints.includes(c,)) {
        this._gmGuidance = {
          ...this._gmGuidance,
          constraints: [...this._gmGuidance.constraints, c,],
        };
      }

      this._gmNewConstraint = "";
    },

    /**
     * @param {string} constraint
     * @returns {void}
     */
    removeGmConstraint(constraint: string,) {
      const kept: string[] = [];
      for (const c of this._gmGuidance.constraints) {
        if (c !== constraint) { kept.push(c,); }
      }

      this._gmGuidance = { ...this._gmGuidance, constraints: kept, };
    },

    /**
     * @param {string} actorId
     * @param {GmTurnPriority} level
     * @returns {void}
     */
    setGmTurnPriority(actorId: string, level: GmTurnPriority,) {
      this._gmGuidance = {
        ...this._gmGuidance,
        turnPriority: { ...this._gmGuidance.turnPriority, [actorId]: level, },
      };
    },

    /**
     * @returns {Promise<void>}
     */
    async applyGmGuidance() {
      const chatId = activeChatId();
      if (!chatId) { return; }
      this._gmGuidanceLoading = true;
      try {
        const res = await apiFetch(`/api/v1/chats/${chatId}/gm-guidance`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ storyMode: this._storyMode, gmGuidance: this._gmGuidance, },),
        },);

        if (res.ok) {
          this.$dispatch?.("show-toast", { type: "success", message: t("toasts.gmGuidanceApplied",), },);
        } else {
          const err = await safeResponseJson(res,) as any;
          if (err === null) { throw new Error("Malformed JSON response",); }
          this.$dispatch?.("show-toast", { type: "error", message: err.error || t("toasts.gmGuidanceFailed",), },);
        }
      } catch {
        this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkErrorSavingSettings",), },);
      } finally {
        this._gmGuidanceLoading = false;
      }
    },

    /**
     * @returns {Promise<void>}
     */
    async clearGmGuidance() {
      this._gmGuidance = { constraints: [], turnPriority: {}, };
      this._gmNewConstraint = "";
      await this.applyGmGuidance();
    },
  };

  return component;
};
