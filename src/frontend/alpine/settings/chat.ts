// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { storageSet, } from "../../storage";
import { setLocalInferenceOptIn, } from "../local-inference";
import type { SettingsState, } from "./types";

/** Chat preference flags shared by the settings page and the settings modal. */
export interface ChatPreferenceFlags {
  enterToSend: boolean;
  autoScroll: boolean;
  inlinePreview: boolean;
  tablesAsCards: boolean;
  detailLevel: string;
}

/**
 * Write the chat preference flags to localStorage. One helper for both
 * settings surfaces so the modal and the standalone page cannot drift.
 */
export function writeChatPreferenceLocals(flags: ChatPreferenceFlags,): void {
  storageSet("local", "chat-enter-to-send", flags.enterToSend ? "1" : "0",);
  storageSet("local", "chat-auto-scroll", flags.autoScroll ? "1" : "0",);
  storageSet("local", "chat-inline-preview", flags.inlinePreview ? "1" : "0",);
  storageSet("local", "chat-detail-level", flags.detailLevel,);
  storageSet("local", "chat-tables-as-cards", flags.tablesAsCards ? "1" : "0",);
}

/**
 * Server payload for the chat preference flags. users.settings is the
 * cross-device source of truth; the local copies only mirror this browser
 * (BUG-bug-chat-settings-toggles-not-persisted).
 */
export function chatPreferencePayload(flags: ChatPreferenceFlags,): Record<string, unknown> {
  return {
    enterToSend: flags.enterToSend,
    autoScroll: flags.autoScroll,
    inlinePreview: flags.inlinePreview,
    tablesAsCards: flags.tablesAsCards,
    detailLevel: flags.detailLevel,
  };
}

/**
 * @returns {Partial<SettingsState> & ThisType<SettingsState>}
 */
export function chat(): Partial<SettingsState> & ThisType<SettingsState> {
  return {
    /**
     * @returns {Promise<void>}
     */
    async saveChat() {
      const flags: ChatPreferenceFlags = {
        enterToSend: this.enterToSend,
        autoScroll: this.autoScroll,
        inlinePreview: this.inlinePreview,
        tablesAsCards: this.tablesAsCards,
        detailLevel: this.detailLevel,
      };

      writeChatPreferenceLocals(flags,);
      setLocalInferenceOptIn(this.localInferenceOptIn,);
      await this.persistSettings(chatPreferencePayload(flags,),);
    },
  };
}
