// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
import { apiFetch, } from "./../htmx";
import { jsonBody, } from "./../json";
import { log as rootLog, } from "./../logger";
import type { ChatState, } from "./../types";

const log = rootLog.child({ module: "mood", },);

export const moodStateLoading: Partial<ChatState> & ThisType<ChatState> = {
  /**
   * @throws {Error}
   * @returns {Promise<void>}
   */
  async loadMood() {
    const chatId = this.activeChat;
    if (!chatId) { return; }
    this._moodLoading = true;
    try {
      // Get the character (NPC) in this chat
      const res = await apiFetch(`/api/v1/chats/${chatId}/participants`,);
      if (!res.ok) { return; }
      const participants = await safeResponseJson(res,) as any;
      if (participants === null) { throw new Error("Malformed JSON response",); }
      // Stale-response guard: the user switched chats while this fetch was in flight.
      if (this.activeChat !== chatId) { return; }
      const npc = Array.isArray(participants,)
        ? participants.find((p: any,) => p.role_in_chat === "member" && p.actor_type !== "user")
        : null;

      if (!npc?.actor_id) { return; }

      // Resolve the chat's world so mood is read from the world-scoped record
      // (falls back to the global mood when the chat has no world).
      this._activeChatWorldId = null;
      try {
        const chatRes = await apiFetch(`/api/v1/chats/${chatId}`,);
        if (chatRes.ok) {
          const activeChat = await safeResponseJson(chatRes,) as any;
          if (activeChat === null) { throw new Error("Malformed JSON response",); }
          // Stale-response guard: the user switched chats while this fetch was in flight.
          if (this.activeChat !== chatId) { return; }
          this._activeChatWorldId = activeChat.world_id ?? null;
        }
      } catch { /* keep null */ }

      const worldQuery = this._activeChatWorldId ? `?worldId=${this._activeChatWorldId}` : "";
      let moodRes: Response | null = null;
      try {
        moodRes = await apiFetch(`/api/v1/actors/${npc.actor_id}/mood${worldQuery}`,);
      } catch (error) {
        // 404 is the documented answer for "actor has no mood record yet"
        // (src/routes/character-mood/state.ts); only real failures propagate.
        if ((error as Error & { status?: number }).status !== 404) { throw error; }
      }

      if (moodRes?.ok) {
        const mood = await safeResponseJson(moodRes,) as any;
        if (mood === null) { throw new Error("Malformed JSON response",); }
        // Stale-response guard: the user switched chats while this fetch was in flight.
        if (this.activeChat !== chatId) { return; }
        this._mood = {
          happiness: mood.happiness ?? 50,
          currentMood: mood.current_mood ?? "neutral",
          baseMood: mood.base_mood ?? "neutral",
          moodStability: mood.mood_stability ?? 0.5,
          lastMoodChange: mood.last_mood_change ?? "",
          expressionModifiers: mood.expression_modifiers ?? {},
        };

        this._moodSliderValue = this._mood.happiness;
      }

      // Stale-response guard: the user switched chats while this fetch was in flight.
      if (this.activeChat !== chatId) { return; }
      // Check if user can edit mood (GM or admin role)
      this._moodCanEdit = this.userRole === "admin" || this.userRole === "solo";

      // Load emotion avatars for this character
      await this.loadEmotionAvatars();

      if (this.activeChat !== chatId) { return; }
      // Load active emotions for this character
      await this.loadEmotions();
    } catch (error) {
      if (this.activeChat !== chatId) { return; }
      log.error("Failed to load mood", error instanceof Error ? error : undefined, {},);
    } finally {
      if (this.activeChat === chatId) { this._moodLoading = false; }
    }
  },

  /**
   * @param {number} happiness
   * @returns {Promise<void>}
   */
  async updateMoodHappiness(happiness: number,) {
    if (!this._mood || !this.activeChat) { return; }
    try {
      // Get the character (NPC) in this chat
      const res = await apiFetch(`/api/v1/chats/${this.activeChat}/participants`,);
      if (!res.ok) { return; }
      const participants = await safeResponseJson(res,) as any;
      if (participants === null) { throw new Error("Malformed JSON response",); }
      const npc = Array.isArray(participants,)
        ? participants.find((p: any,) => p.role_in_chat === "member" && p.actor_type !== "user")
        : null;

      if (!npc?.actor_id) { return; }

      await apiFetch(`/api/v1/actors/${npc.actor_id}/mood`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({
          happiness,
          worldId: this._activeChatWorldId ?? undefined,
        },),
      },);

      if (this._mood) {
        this._mood.happiness = happiness;
        this._mood.currentMood = this._happinessToMood(happiness,);
      }
    } catch (error) {
      log.error("Failed to update mood happiness", error instanceof Error ? error : undefined, {},);
    }
  },

  /**
   * @param {number} delta
   * @returns {Promise<void>}
   */
  async applyMoodDelta(delta: number,) {
    if (!this._mood || !this.activeChat) { return; }
    try {
      const res = await apiFetch(`/api/v1/chats/${this.activeChat}/participants`,);
      if (!res.ok) { return; }
      const participants = await safeResponseJson(res,) as any;
      if (participants === null) { throw new Error("Malformed JSON response",); }
      const npc = Array.isArray(participants,)
        ? participants.find((p: any,) => p.role_in_chat === "member" && p.actor_type !== "user")
        : null;

      if (!npc?.actor_id) { return; }

      const moodRes = await apiFetch(`/api/v1/actors/${npc.actor_id}/mood/delta`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({
          delta,
          worldId: this._activeChatWorldId ?? undefined,
        },),
      },);

      if (moodRes.ok) {
        const mood = await safeResponseJson(moodRes,) as any;
        if (mood === null) { throw new Error("Malformed JSON response",); }
        if (this._mood) {
          this._mood.happiness = mood.happiness;
          this._mood.currentMood = mood.current_mood;
          this._moodSliderValue = mood.happiness;
        }
      }
    } catch (error) {
      log.error("Failed to apply mood delta", error instanceof Error ? error : undefined, {},);
    }
  },

  /**
   * @param {number} happiness
   * @returns {string}
   */
  _happinessToMood(happiness: number,): string {
    if (happiness >= 80) { return "ecstatic"; }
    if (happiness >= 60) { return "happy"; }
    if (happiness >= 45) { return "neutral"; }
    if (happiness >= 25) { return "sad"; }
    return "miserable";
  },

  /**
   * @param {string} mood
   * @returns {string}
   */
  _getMoodEmoji(mood: string,): string {
    const emojis: Record<string, string> = {
      ecstatic: "😆",
      happy: "😊",
      neutral: "😐",
      sad: "😢",
      miserable: "😣",
      angry: "😠",
      anxious: "😰",
      calm: "😌",
      excited: "🤗",
      confused: "😕",
      proud: "😎",
      loving: "😍",
      bored: "😴",
    };

    return emojis[mood] ?? "😐";
  },

  /**
   * @param {number} happiness
   * @returns {string}
   */
  _getMoodColor(happiness: number,): string {
    if (happiness >= 80) { return "#22c55e"; } // green
    if (happiness >= 60) { return "#84cc16"; } // lime
    if (happiness >= 45) { return "#eab308"; } // yellow
    if (happiness >= 25) { return "#f97316"; } // orange
    return "#ef4444"; // red
  },
};
