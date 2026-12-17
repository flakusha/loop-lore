// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Component, } from "../pi";

/** */
export interface ChatMessage {
  id: string;
  role: string;
  content: string;
  actorName?: string;
  /** Attachment descriptors echoed by the message API; rendered as a chip. */
  attachments?: ReadonlyArray<{ assetId: string }>;
}

/** */
export interface ChatWidgetOptions {
  sessionToken?: string;
  onChatChange?: (chatId: string,) => void;
  /** Fired after a successful `/image` or `/upload` flow so the host can
   * reload the asset sidebar — the widget holds no sidebar reference. */
  onAssetsRefresh?: () => void;
  /** Link an uploaded asset to the active chat. Wired by the host to the
   * sidebar's `attachAsset`; absent in tests that build the widget bare,
   * where the upload flow reports the id and skips the link step. */
  linkAsset?: (assetId: string,) => Promise<boolean>;
  /** Overrides the send-message timeout; defaults to `TUI_DEFAULTS.sendTimeoutMs`. */
  sendTimeoutMs?: number;
  /** Ask the host to move the pi-tui keyboard focus to a widget-owned target
   *  (input or transcript). Absent in tests that drive the widget bare. */
  onFocusRequest?: (target: Component,) => void;
  /** Repaint hook; the shell routes this to the pi-tui renderer. */
  onRequestRender?: () => void;
}

/**
 * Handle for the widget's runtime state + UI callbacks, threaded into the
 * dispatcher modules (display / api) instead of relying on `this`.
 */
/** The in-flight send a host can abort and cancel by chat id. */
export interface ActiveSend {
  chatId: string;
  abort(): void;
}

export interface ChatHost {
  /** Ask the host for a repaint (the shell routes this to the pi-tui renderer). */
  requestRender(): void;
  chatId: string | null;
  messages: ChatMessage[];
  isSending: boolean;
  /** Register the active send abort hook, or clear it when the send settles. */
  setActiveSend?(send: ActiveSend | null,): void;
  sessionToken: string | undefined;
  /** Send-message timeout in ms; covers one full assistant generation. */
  sendTimeoutMs: number;
  addMessage(message: ChatMessage,): void;
  /** Replace the rendered transcript; the list and its row counter are the
   * widget's to keep in step, so the dispatcher hands the page over whole. */
  setMessages(messages: ChatMessage[],): void;
  scrollToBottom(): void;
  showTyping(): void;
  hideTyping(): void;
  /** Live generation row. Optional so bare test hosts keep working; the real
   * widget replaces one row as tokens arrive instead of polling pages. */
  setStreamContent?(content: string | null,): void;
  showError(message: string,): void;
}
