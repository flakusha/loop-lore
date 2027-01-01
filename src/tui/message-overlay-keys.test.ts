// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Message overlay shortcuts. */
import { describe, expect, it, } from "bun:test";
import { handleMessageOverlayKey, } from "./message-overlay-keys";

describe("handleMessageOverlayKey", () => {
  it("ignores unrelated keys while typing", () => {
    const host = { isTyping: () => true, } as Parameters<typeof handleMessageOverlayKey>[0];
    expect(handleMessageOverlayKey(host, "r", () => false, () => {},),).toBe(false,);
  });

  it("flashes a hint for m with no messages and opens messageActions otherwise", () => {
    let flashes = 0;
    let shows = 0;
    const host = {
      isTyping: () => false,
      chat: {
        messages: [] as unknown[],
        flashHint: () => {
          flashes++;
        },
      },
      messageActions: {
        show: () => {
          shows++;
        },
      },
    } as unknown as Parameters<typeof handleMessageOverlayKey>[0];

    expect(handleMessageOverlayKey(host, "m", () => false, () => {},),).toBe(true,);
    expect(flashes,).toBe(1,);

    host.chat.messages = [{ id: "m1", role: "assistant", content: "hi", },];
    expect(handleMessageOverlayKey(host, "m", () => false, () => {},),).toBe(true,);
    expect(shows,).toBe(1,);
  });

  it("reports no target for r and opens quickReact when a message is selected", () => {
    const statuses: string[] = [];
    let shows = 0;
    const host = {
      isTyping: () => false,
      chat: { messages: [] as { id: string; role: string; content: string }[], },
      updateStatus: (msg: string,) => {
        statuses.push(msg,);
      },
      quickReact: {
        show: () => {
          shows++;
        },
      },
    } as unknown as Parameters<typeof handleMessageOverlayKey>[0];

    expect(handleMessageOverlayKey(host, "r", () => false, () => {},),).toBe(true,);
    expect(statuses,).toEqual(["No message to react to",],);

    host.chat.messages = [{ id: "m1", role: "assistant", content: "hi", },];
    expect(handleMessageOverlayKey(host, "r", () => false, () => {},),).toBe(true,);
    expect(shows,).toBe(1,);
  });
});
