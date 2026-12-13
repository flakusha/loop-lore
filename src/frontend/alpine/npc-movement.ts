// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NPC movement indicator methods for the chat page.
 *
 * Implements the ChatMovementState slice (movementEvents, loadMovementEvents,
 * getMovementIcon) against GET /api/v1/npc-movement/recent/:chatId. Events
 * are produced by the auto-gen store path (store-npc-movement.ts) when the
 * narration classifies as a location change. Methods are merged into the
 * chatMessages object at call time, so `this` still resolves to the full
 * ChatState.
 */
import { safeResponseJson, } from "../../utils";
import type { ChatState, MovementEvent, } from "./types";

/** Max chips kept for the message-list header strip (route default is 20). */
const NPC_MOVEMENT_MAX = 8;

export const npcMovementMethods: Partial<ChatState> & ThisType<ChatState> = {
  /** */
  movementEvents: [] as MovementEvent[],

  /** */
  loadingMovementEvents: false,

  /**
   * Load recent NPC movement events for the active chat.
   * @returns {Promise<void>}
   */
  async loadMovementEvents() {
    const chatId = this.activeChat;
    if (!chatId) { return; }
    this.loadingMovementEvents = true;
    try {
      const res = await apiFetch(`/api/v1/npc-movement/recent/${chatId}`,);
      // Stale-response guard: a chat switch mid-flight must not let the old
      // chat's events appear on the new chat or clear its loading flag.
      if (this.activeChat !== chatId) { return; }
      if (!res.ok) { return; }
      const events = (await safeResponseJson(res,)) as MovementEvent[];
      if (this.activeChat !== chatId) { return; }
      if (events === null) {
        throw new Error("Malformed JSON response",);
      }

      this.movementEvents = Array.isArray(events,) ? events.slice(-NPC_MOVEMENT_MAX,) : [];
    } catch {
      // non-critical
    } finally {
      // A stale load must not clear the new chat's loading state.
      if (this.activeChat === chatId) {
        this.loadingMovementEvents = false;
      }
    }
  },

  /**
   * Display name for a movement event's actor (participant display_name when
   * loaded, else a truncated id fallback).
   * @param {string} actorId
   * @returns {string}
   */
  npcMovementActorName(actorId: string,) {
    const participant = this._participants.find((p,) => p.actor_id === actorId);
    return participant?.display_name || actorId.slice(0, 8,);
  },

  /**
   * Icon for a movement event: model-inferred moves get a compass, explicit
   * movement verbs get footprints, anything else a pin.
   * @param {string} pattern - Classification source recorded on the event
   * @returns {string}
   */
  getMovementIcon(pattern: string,) {
    if (pattern === "aux-llm") { return "🧭"; }
    if (pattern === "regex") { return "👣"; }
    return "📍";
  },
};
