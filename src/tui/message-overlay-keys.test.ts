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
});
