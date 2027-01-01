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
    const actorId = this.impersonationActive ? null : this.currentCharacter?.id ?? null;
    if (!this.impersonationActive && !actorId) { return; }
    try {
      await apiFetch(`/api/v1/chats/${this.activeChat}/impersonate`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: jsonBody({ impersonateActorId: actorId, },),
      },);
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

        const rows = Array.isArray(participants,)
          ? participants as {
            actor_id?: string;
            role_in_chat?: string;
            persona_id?: string | null;
            impersonate_actor_id?: string | null;
          }[]
          : [];

        const userId = typeof this.userId === "string" ? this.userId : "";
        // ponytail: owner-role fallback only while userId is empty (loadUserInfo races chat boot).
        const me = userId
          ? rows.find((p,) => p.actor_id === userId)
          : rows.find((p,) => p.role_in_chat === "owner");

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
