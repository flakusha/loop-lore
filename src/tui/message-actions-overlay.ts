// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Small action palette for the selected/last chat message (`m`).
 * Prefills arg-taking commands, dispatches no-arg commands, copies message text.
 */
import type { ChatWidget, } from "./chat";
import type { ChatMessage, } from "./chat/types";
import { renderFramed, } from "./frame";
import { escapeMarkup, } from "./markup";
import { MenuList, } from "./menu";
import type { Component, Focusable, } from "./pi";

type Action = {
  label: string;
  run: () => void | Promise<void>;
};

/** Construction options for {@link MessageActionsOverlay}. */
export interface MessageActionsOverlayOptions {
  chat: ChatWidget;
  onRequestRender?: () => void;
}

/** Message action palette over the selected/last message. */
export class MessageActionsOverlay implements Component, Focusable {
  focused = false;
  private visibleFlag = false;
  private actions: Action[] = [];
  private target: ChatMessage | undefined;
  private readonly chat: ChatWidget;
  private readonly requestRender: () => void;
  private readonly menu: MenuList;

  /** @param options - chat host and repaint hook */
  constructor(options: MessageActionsOverlayOptions,) {
    this.chat = options.chat;
    this.requestRender = options.onRequestRender ?? ((): undefined => undefined);
    this.menu = new MenuList({
      rows: () => this.actions.map((action,) => action.label),
      onSelect: (index,) => {
        const action = this.actions[index];
        const target = this.target;
        if (!action || !target) { return; }
        this.hide();
        void action.run();
        this.chat.focusInput();
        this.requestRender();
      },
    },);
  }

  private targetMessage(): ChatMessage | undefined {
    return this.chat.messages.find((m,) => m.id === this.chat.selectedMessageId) ?? this.chat.messages.at(-1,);
  }

  private flash(text: string,): void {
    this.chat.flashHint(text,);
  }

  private prefill(text: string,): void {
    this.chat.input.setValue(text,);
    this.chat.completer.update(text,);
  }

  private dispatchCommand(text: string,): void {
    void this.chat.dispatchCommand(text,);
  }

  private copyTarget(): void {
    const target = this.targetMessage();
    if (target) { this.chat.copyText(target.content, "message",); }
    else { this.flash("No message to copy.",); }
  }

  private buildActions(message: ChatMessage,): Action[] {
    return [
      { label: "React...", run: () => this.prefill("/react ",), },
      { label: "Edit...", run: () => this.prefill("/edit ",), },
      { label: "Pin", run: () => void this.dispatchCommand("/pin",), },
      { label: "Unpin", run: () => void this.dispatchCommand("/unpin",), },
      { label: "Clear reactions", run: () => void this.dispatchCommand("/clear-reactions",), },
      { label: "Seen", run: () => void this.dispatchCommand("/seen",), },
      { label: "Copy text", run: () => this.copyTarget(), },
      { label: "Delete...", run: () => this.prefill(`/delete ${message.id}`,), },
    ];
  }

  /** @returns whether the overlay is shown */
  isVisible(): boolean {
    return this.visibleFlag;
  }

  /** Open over the current target message. */
  show(): void {
    const target = this.targetMessage();
    if (!target) {
      this.flash("No messages to act on.",);
      this.hide();
      return;
    }

    this.target = target;
    this.actions = this.buildActions(target,);
    this.menu.resetCursor();
    this.visibleFlag = true;
    this.requestRender();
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

  /** @param data - raw key data from pi-tui */
  handleInput(data: string,): void {
    if (!this.visibleFlag) { return; }
    this.menu.handleInput(data,);
    this.requestRender();
  }

  /** @param width - terminal columns */
  render(width: number,): readonly string[] {
    if (!this.visibleFlag) { return []; }
    const inner = Math.max(20, width - 4,);
    this.menu.setHeight(Math.max(1, this.actions.length,),);
    const target = this.target;
    const who = target ? (target.actorName ?? target.role) : "?";
    const preview = (target?.content ?? "").replace(/\s+/g, " ",).slice(0, 40,);
    const title = `Message actions · ${escapeMarkup(who,)}: ${escapeMarkup(preview,)}`;
    const hint = "{gray-fg}Enter run · Esc close{/gray-fg}";
    return renderFramed({
      title,
      rows: [hint, "", ...this.menu.render(inner,),],
      width,
      color: "cyan",
    },);
  }
}
