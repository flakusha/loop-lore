// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { ClipboardWriter, } from "../clipboard";
import type { Component, } from "../pi";
import type { BattleActionPayload, } from "./battle-types";

/** */
export interface ChatMessage {
  id: string;
  role: string;
  content: string;
  actorName?: string;
  /** Attachment descriptors echoed by the message API; rendered as a chip. */
  attachments?: ReadonlyArray<{ assetId: string }>;
  /** Raw `messages.metadata` JSON string (nullable on the wire); battle history
   * carries the id pointer. */
  metadata?: string | null;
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
  /** OSC 52 clipboard sink; defaults to `process.stdout.write`. */
  clipboardWriter?: ClipboardWriter;
}

/** Paging cursor of the transcript window loaded into the widget. */
export interface ChatPaging {
  /** Oldest loaded page number (1 = the chat's first page). */
  page: number;
  /** Total pages the server reported when the window was loaded. */
  totalPages: number;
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
  /** Selected transcript message id; `null` / absent = legacy last-message tools. */
  selectedMessageId?: string | null;
  isSending: boolean;
  /** Register the active send abort hook, or clear it when the send settles. */
  setActiveSend?(send: ActiveSend | null,): void;
  sessionToken: string | undefined;
  /** Send-message timeout in ms; covers one full assistant generation. */
  sendTimeoutMs: number;
  addMessage(message: ChatMessage,): void;
  /** Paging cursor of the loaded transcript; set by the message loader. */
  paging?: ChatPaging;
  /** Prepend an older page above the transcript without dropping the tail. */
  prependMessages?(messages: ChatMessage[],): void;
  /** Replace the rendered transcript; the list and its row counter are the
   * widget's to keep in step, so the dispatcher hands the page over whole. */
  setMessages(messages: ChatMessage[],): void;
  scrollToBottom(): void;
  /** Show the working placeholder; `cancelable` adds the Esc hint. */
  showTyping(cancelable?: boolean,): void;
  hideTyping(): void;
  /** Live generation row. Optional so bare test hosts keep working; the real
   * widget replaces one row as tokens arrive instead of polling pages.
   * `markdown` renders the snapshot as markdown (server-accepted
   * `?format=md` stream) instead of HTML-stripped plain text. */
  setStreamContent?(content: string | null, markdown?: boolean,): void;
  /** Live thinking row, separate from the assistant row. Optional so bare
   * test hosts keep working; `null` clears it (first token, done, error). */
  setThinkingContent?(content: string | null,): void;
  /** One-line summary of a tool call the stream reported. */
  addToolRow?(summary: string,): void;
  /** Remember a terminal battle payload for the transcript card and the log
   * overlay. Optional so bare test hosts keep working. `messageText` is the
   * persisted system-message text the payload came with (attachment key). */
  rememberBattlePayload?(payload: BattleActionPayload, messageText: string,): void;
  showError(message: string,): void;
}
