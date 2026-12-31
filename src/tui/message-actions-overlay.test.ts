// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the message action palette (`m`). */
import { describe, expect, it, } from "bun:test";
import { MessageActionsOverlay, } from "./message-actions-overlay";
import { stripAnsi, } from "./test-support";

const ENTER = "\r";
const DOWN = "\x1b[B";

type FakeChat = {
  messages: Array<{ id: string; role: "user" | "assistant" | "system"; content: string; actorName?: string }>;
  selectedMessageId: string | null;
  input: { setValue(text: string,): void };
  completer: { update(text: string,): void };
  prefilled: string[];
  commands: string[];
  copied: number;
  flashes: string[];
  focused: number;
  flashHint(text: string,): void;
  copyText(text: string, label: string,): void;
  dispatchCommand(text: string,): Promise<void>;
  focusInput(): void;
};

function fakeChat(overrides: Partial<FakeChat> = {},): FakeChat {
  const messages = overrides.messages ?? [
    { id: "m1", role: "user", content: "hello there", actorName: "Alice", },
    { id: "m2", role: "assistant", content: "hi!", actorName: "Bot", },
  ];

  const chat: FakeChat = {
    messages,
    selectedMessageId: overrides.selectedMessageId ?? null,
    input: {
      setValue: (text: string,) => {
        chat.prefilled.push(text,);
      },
    },
    completer: { update: () => {}, },
    prefilled: [],
    commands: [],
    copied: 0,
    flashes: [],
    focused: 0,
    flashHint(text: string,) {
      this.flashes.push(text,);
    },
    copyText() {
      this.copied++;
    },
    async dispatchCommand(text: string,) {
      this.commands.push(text,);
    },
    focusInput() {
      this.focused++;
    },
    ...overrides,
  };

  return chat;
}

function build(overrides: Partial<FakeChat> = {},) {
  const chat = fakeChat(overrides,);
  const overlay = new MessageActionsOverlay({ chat: chat as never, },);
  return { chat, overlay, };
}

function renderedLines(overlay: MessageActionsOverlay, width = 60,): string[] {
  return overlay.render(width,).map((line,) => stripAnsi(line,));
}

describe("MessageActionsOverlay", () => {
  it("opens over the last message and lists actions", () => {
    const { overlay, } = build();
    overlay.show();

    expect(overlay.isVisible(),).toBe(true,);
    const text = renderedLines(overlay,).join("\n",);
    expect(text,).toContain("React...",);
    expect(text,).toContain("Edit...",);
    expect(text,).toContain("Pin",);
    expect(text,).toContain("Unpin",);
    expect(text,).toContain("Clear reactions",);
    expect(text,).toContain("Seen",);
    expect(text,).toContain("Copy text",);
    expect(text,).toContain("Delete...",);
    expect(text,).toContain("Bot: hi!",);
  });

  it("does not open when there are no messages", () => {
    const { chat, overlay, } = build({ messages: [], },);
    chat.messages = [];
    overlay.show();
    expect(overlay.isVisible(),).toBe(false,);
  });

  it("Enter on React prefills /react and closes", () => {
    const { chat, overlay, } = build();
    overlay.show();
    overlay.handleInput(ENTER,);

    expect(overlay.isVisible(),).toBe(false,);
    expect(chat.prefilled,).toEqual(["/react ",],);
    expect(chat.focused,).toBe(1,);
  });

  it("Enter on Copy text copies target message and closes", () => {
    const { chat, overlay, } = build();
    overlay.show();
    // move to Copy text (index 6)
    for (let i = 0; i < 6; i++) { overlay.handleInput(DOWN,); }
    overlay.handleInput(ENTER,);

    expect(overlay.isVisible(),).toBe(false,);
    expect(chat.copied,).toBe(1,);
    expect(chat.focused,).toBe(1,);
  });

  it("Enter on Pin dispatches /pin", () => {
    const { chat, overlay, } = build();
    overlay.show();
    overlay.handleInput(DOWN,); // Edit
    overlay.handleInput(DOWN,); // Pin
    overlay.handleInput(ENTER,);

    expect(overlay.isVisible(),).toBe(false,);
    expect(chat.commands,).toEqual(["/pin",],);
  });

  it("Enter on Delete prefills delete with target id", () => {
    const { chat, overlay, } = build({ selectedMessageId: "m1", },);
    overlay.show();
    // navigate to Delete... (last)
    for (let i = 0; i < 7; i++) { overlay.handleInput(DOWN,); }
    overlay.handleInput(ENTER,);

    expect(overlay.isVisible(),).toBe(false,);
    expect(chat.prefilled,).toEqual(["/delete m1",],);
  });

  it("dismiss closes when visible", () => {
    const { overlay, } = build();
    overlay.show();
    expect(overlay.dismiss(),).toBe(true,);
    expect(overlay.isVisible(),).toBe(false,);
    expect(overlay.dismiss(),).toBe(false,);
  });

  it("uses selected message when present", () => {
    const { overlay, } = build({ selectedMessageId: "m1", },);
    overlay.show();
    const text = renderedLines(overlay,).join("\n",);
    expect(text,).toContain("Alice: hello there",);
  });
});
