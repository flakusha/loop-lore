// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
import { apiFetch, } from "../htmx";
import { jsonBody, } from "../json";
import type { ChatState, } from "../types";

/**
 * Persona and impersonation actions for the chat settings modal. Mixed into
 * `chatSettings` so they run with full `ChatState` context.
 */
export const personaActions: Partial<ChatState> & ThisType<ChatState> = {
  /**
   * @returns {Promise<void>}
   */
  async loadPersonas() {
    try {
      const res = await apiFetch("/api/v1/personas",);
      if (res.ok) {
        const personas = await safeResponseJson(res,);
        if (personas === null) {
          throw new Error("Malformed JSON response",);
        }

        this._personas = personas as { id: string; name?: string }[];
      }
    } catch {
      /* ignore */
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async setPersona() {
    if (!this.activeChat) { return; }
    try {
      await apiFetch(`/api/v1/chats/${this.activeChat}/persona`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ personaId: this._selectedPersonaId, },),
      },);
    } catch {
      /* non-critical */
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async toggleImpersonation() {
    if (!this.activeChat) { return; }
    const actorId = this._impersonatingActorId;
    try {
      if (actorId && this.impersonationActive) {
        await apiFetch(`/api/v1/chats/${this.activeChat}/impersonate`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ impersonateActorId: actorId, },),
        },);
      } else {
        await apiFetch(`/api/v1/chats/${this.activeChat}/impersonate`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ impersonateActorId: null, },),
        },);
      }
    } catch {
      /* non-critical */
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async loadImpersonationState() {
    const chatId = this.activeChat;
    if (!chatId || this._impersonationLoaded) { return; }
    this._impersonationLoaded = true;
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/participants`,);
      if (res.ok) {
        const participants = await safeResponseJson(res,);
        if (participants === null) {
          throw new Error("Malformed JSON response",);
        }

        // Stale-response guard: the user switched chats while this fetch was in flight.
        if (this.activeChat !== chatId) {
          this._impersonationLoaded = false;
          return;
        }

        const me = Array.isArray(participants,)
          ? participants.find((p: any,) => p.role_in_chat === "owner")
          : null;

        if (me) {
          this._selectedPersonaId = me.persona_id || null;
          this._impersonatingActorId = me.impersonate_actor_id || null;
          this.impersonationActive = !!me.impersonate_actor_id;
        }
      }
    } catch {
      /* ignore */
    }

    await this.loadPersonas();
  },
};
