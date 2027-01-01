// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
import { apiFetch, } from "./../htmx";
import { log as rootLog, } from "./../logger";
import type { ChatState, } from "./../types";

const log = rootLog.child({ module: "mood", },);

export const moodStateEmotions: Partial<ChatState> & ThisType<ChatState> = {
  /**
   * Load active emotions for the current character and join them with global
   * emotion definitions so the template can render each emotion chip.
   * Populates _activeEmotions with { def: { id, icon, display_name }, intensity }.
   */
  async loadEmotions() {
    const actorId = this._getCharacterActorId();
    const chatId = this.activeChat;
    if (!actorId) { return; }
    this._activeEmotionsLoading = true;
    try {
      const [activeRes, defsRes,] = await Promise.allSettled([
        apiFetch(`/api/v1/actors/${actorId}/emotions`,),
        apiFetch(`/api/v1/emotions`,),
      ],);

      if (this._getCharacterActorId() !== actorId || this.activeChat !== chatId) { return; }

      if (activeRes.status !== "fulfilled" || defsRes.status !== "fulfilled") {
        throw new Error("emotion load failed",);
      }

      if (!activeRes.value.ok || !defsRes.value.ok) { return; }

      const active = await safeResponseJson(activeRes.value,) as Record<string, any>;
      if (active === null) {
        throw new Error("Malformed JSON response",);
      }

      const defs = await safeResponseJson(defsRes.value,) as Record<string, any>;
      if (this._getCharacterActorId() !== actorId || this.activeChat !== chatId) { return; }
      if (defs === null) {
        throw new Error("Malformed JSON response",);
      }

      const defMap = new Map<string, { id: string; icon: string | null; display_name: string }>();
      const defList = Array.isArray(defs,) ? defs : defs?.data ?? [];
      for (const d of defList) {
        defMap.set(d.id, { id: d.id, icon: d.icon ?? null, display_name: d.display_name, },);
      }

      const activeList = Array.isArray(active,) ? active : active?.data ?? [];
      const outEmotions: typeof this._activeEmotions = [];
      for (const e of activeList) {
        const def = defMap.get(e.emotion_id,);
        if (def) {
          outEmotions.push({ def, intensity: e.intensity ?? 0.5, },);
        }
      }

      this._activeEmotions = outEmotions;
    } catch (error) {
      if (this._getCharacterActorId() !== actorId || this.activeChat !== chatId) { return; }
      log.error("Failed to load active emotions", error instanceof Error ? error : undefined, {},);
    } finally {
      if (this._getCharacterActorId() === actorId && this.activeChat === chatId) {
        this._activeEmotionsLoading = false;
      }
    }
  },

  /** Get the active emotions list (joined with definitions). */
  /**
   * @returns {{ def: { id: string; icon: string | null; display_name: string; }; intensity: number; }[]}
   */
  getActiveEmotions() {
    return this._activeEmotions;
  },
};
