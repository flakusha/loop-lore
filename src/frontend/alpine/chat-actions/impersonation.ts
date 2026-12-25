// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
import { apiFetch, } from "../htmx";
import { t, } from "../i18n";
import { jsonBody, } from "../json";
import type { ChatState, } from "../types";

export const impersonation: Partial<ChatState> & ThisType<ChatState> = {
  /**
   * @returns {Promise<void>}
   */
  async toggleImpersonate() {
    if (!this.activeChat || !this.currentCharacter) {
      this.$dispatch?.("show-toast", { type: "warning", message: t("toasts.noChatOrCharacter",), },);
      return;
    }

    try {
      if (this.impersonationActive) {
        const res = await apiFetch(`/api/v1/chats/${this.activeChat}/impersonate`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ impersonateActorId: null, },),
        },);

        if (res.ok) {
          this.impersonationActive = false;
          this.impersonatingActorId = null;
          this.$dispatch?.("show-toast", { type: "info", message: t("toasts.impersonationEnded",), },);
        } else {
          const err = await safeResponseJson(res,) as any;
          if (err === null) { throw new Error("Malformed JSON response",); }
          this.$dispatch?.("show-toast", {
            type: "error",
            message: err.error || t("toasts.failedEndImpersonation",),
          },);
        }
      } else {
        const res = await apiFetch(`/api/v1/chats/${this.activeChat}/impersonate`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ impersonateActorId: this.currentCharacter.id, },),
        },);

        if (res.ok) {
          this.impersonationActive = true;
          this.impersonatingActorId = this.currentCharacter.id;
          this.$dispatch?.("show-toast", {
            type: "info",
            message: t("toasts.playingAs", {
              name: this.currentCharacter.display_name || this.currentCharacter.name || "",
            },),
          },);
        } else {
          const err = await safeResponseJson(res,) as any;
          if (err === null) { throw new Error("Malformed JSON response",); }
          this.$dispatch?.("show-toast", {
            type: "error",
            message: err.error || t("toasts.failedStartImpersonation",),
          },);
        }
      }
    } catch {
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkErrorTogglingImpersonation",), },);
    }
  },

  /**
   * Dispatch entrypoint used by command-buttons.runCommand for the
   * "impersonate" / "char" buttons. The `cmd` argument is currently
   * informational — both commands invoke the existing toggle behavior,
   * which starts or ends impersonation depending on current state.
   * @param _cmd
   */
  async impersonate(_cmd: string,): Promise<void> {
    await this.toggleImpersonate();
  },

  /**
   * @returns {Promise<void>}
   */
  async loadImpersonationState() {
    const chatId = this.activeChat;
    if (!chatId) { return; }
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/participants`,);
      if (!res.ok) { return; }
      const data = await safeResponseJson(res,) as any;
      if (data === null) { throw new Error("Malformed JSON response",); }
      // Stale-response guard: the user switched chats while this fetch was in flight.
      if (this.activeChat !== chatId) { return; }
      const participants: {
        actor_id?: string;
        display_name?: string;
        impersonate_actor_id?: string | null;
      }[] = data.data || [];

      const userId = typeof this.userId === "string" ? this.userId : "";
      let me: (typeof participants)[number] | undefined;
      if (userId) {
        me = participants.find((p,) => p.actor_id === userId);
        if (!me) {
          this.impersonationActive = false;
          this.impersonatingActorId = null;
          return;
        }
      } else {
        // ponytail: legacy role/name resolution only while userId is empty (loadUserInfo races chat boot).
        me = participants.find(
          (p,) => p.actor_id === this.userRole || p.display_name === this.userDisplayName,
        );

        if (!me) {
          const selfParticipant = participants.find((p,) => !!p.impersonate_actor_id);

          if (selfParticipant) {
            this.impersonationActive = true;
            this.impersonatingActorId = selfParticipant.impersonate_actor_id!;
          }

          return;
        }
      }

      if (me.impersonate_actor_id) {
        this.impersonationActive = true;
        this.impersonatingActorId = me.impersonate_actor_id;
      } else {
        this.impersonationActive = false;
        this.impersonatingActorId = null;
      }
    } catch {
      // Silent
    }
  },
};
