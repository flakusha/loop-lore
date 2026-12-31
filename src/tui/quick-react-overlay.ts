// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
/**
 * Quick-react overlay (`r`): pick a quick emoji for the selected/last message.
 * Emojis and the toggle route are the same ones `/react` uses.
 */
import { quickEmojis, toggleReaction, } from "./chat/message-tools-commands";
import { renderFramed, } from "./frame";
import { escapeMarkup, } from "./markup";
import { type Component, type Focusable, matchesKey, } from "./pi";

/** Construction options for {@link QuickReactOverlay}. */
export interface QuickReactOverlayOptions {
  sessionToken?: string;
  /** Resolve the target transcript message on each open. */
  getTargetMessageId: () => string | undefined;
  /** Reload the transcript after a successful toggle. */
  refreshMessages?: () => Promise<void>;
  onRequestRender?: () => void;
  /** Flash a one-line shell status after toggle / errors. */
  onStatus?: (msg: string,) => void;
}

/** Emoji picker for the selected/last transcript message; opens fresh each time. */
export class QuickReactOverlay implements Component, Focusable {
  focused = false;
  items: string[] = [];
  selected = 0;
  status = "";
  messageId: string | null = null;
  private visibleFlag = false;
  private sessionToken: string | undefined;
  private readonly getTargetMessageId: () => string | undefined;
  private readonly refreshMessages?: () => Promise<void>;
  private readonly requestRender: () => void;
  private readonly onStatus?: (msg: string,) => void;

  /** @param options - target resolver, refresh hook and repaint callbacks */
  constructor(options: QuickReactOverlayOptions,) {
    this.sessionToken = options.sessionToken;
    this.getTargetMessageId = options.getTargetMessageId;
    this.refreshMessages = options.refreshMessages;
    this.requestRender = options.onRequestRender ?? ((): undefined => undefined);
    this.onStatus = options.onStatus;
  }

  /** Update the session token after sign-in / sign-out. */
  setSessionToken(token?: string,): void {
    this.sessionToken = token;
  }

  /** @returns whether the overlay is shown */
  isVisible(): boolean {
    return this.visibleFlag;
  }

  /** Open for the current target and load the quick emoji list. */
  show(): void {
    this.visibleFlag = true;
    this.items = [];
    this.selected = 0;
    this.status = "";
    this.messageId = this.getTargetMessageId() ?? null;
    if (!this.messageId) {
      this.setStatus("No message to react to",);
      return;
    }

    void this.refresh();
  }

  /** Close the overlay. */
  hide(): void {
    this.visibleFlag = false;
    this.requestRender();
  }

  /** @returns true when the overlay was open and is now closed */
  dismiss(): boolean {
    if (!this.visibleFlag) { return false; }
    this.hide();
    return true;
  }

  /** Reload the quick emoji list from the server. */
  async refresh(): Promise<void> {
    const result = await quickEmojis(this.sessionToken,);
    if (!result.ok) {
      this.setStatus(`Reactions failed: ${result.error}`,);
      return;
    }

    this.items = result.data;
    this.selected = Math.min(this.selected, Math.max(0, this.items.length - 1,),);
    this.requestRender();
  }

  /** Toggle the highlighted emoji on the target message, then reload messages. */
  async toggleSelected(): Promise<void> {
    const emoji = this.items[this.selected];
    const messageId = this.messageId;
    if (!emoji || !messageId) { return; }
    const result = await toggleReaction(messageId, emoji, this.sessionToken,);
    if (!result.ok) {
      this.setStatus(`Reaction failed: ${result.error}`,);
      return;
    }

    this.setStatus(`${result.data.toggled ? "Added" : "Removed"} reaction ${emoji}`,);
    await this.refreshMessages?.();
  }

  private setStatus(msg: string,): void {
    this.status = msg;
    this.onStatus?.(msg,);
    this.requestRender();
  }

  /** @param data - raw key data from pi-tui */
  handleInput(data: string,): void {
    if (!this.visibleFlag) { return; }

    if (matchesKey(data, "up",)) {
      this.selected = Math.max(0, this.selected - 1,);
      this.requestRender();
      return;
    }

    if (matchesKey(data, "down",)) {
      this.selected = Math.min(Math.max(0, this.items.length - 1,), this.selected + 1,);
      this.requestRender();
      return;
    }

    if (matchesKey(data, "enter",)) {
      void this.toggleSelected();
    }
  }

  /** @param width - terminal columns */
  render(width: number,): readonly string[] {
    const rows: string[] = [
      ...this.items.map((emoji, index,) => `${index === this.selected ? ">" : " "} ${emoji}`),
      ...(this.items.length === 0 ? ["(no emojis)",] : []),
      "",
      `{gray-fg}${escapeMarkup(this.status || "Enter: toggle reaction | Esc: close",)}{/gray-fg}`,
    ];

    return renderFramed({
      title: "Quick react",
      rows,
      width: Math.max(24, width,),
      color: "yellow",
    },);
  }
}
