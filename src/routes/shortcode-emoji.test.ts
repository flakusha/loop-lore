// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the server shortcode fallback (htmx/no-JS partials).
 */
import { describe, expect, test, } from "bun:test";
import { formatHtml, } from "./chat-export/format";
import { EMOJI_SHORTCODES, renderShortcodes, } from "./shortcode-emoji";
import { renderChatListItems, } from "./views/chat-render";
import { escapeHtml, escapeHtmlAndJsString, } from "./views/escape-html";

const chat = { name: "Test", type: "roleplay", mode: "chat", } as const;

function message(content: string,) {
  return {
    id: "m1",
    content,
    role: "assistant",
    created_at: "2026-01-01T00:00:00.000Z",
    display_name: "Alice",
    model_id: null,
    token_count_total: 42,
  };
}

function row(lastMessage: string, id = "c1",) {
  return [{
    id,
    name: "Chat",
    type: "solo",
    isPinned: false,
    updatedAt: "2026-01-01 00:00:00",
    createdAt: "2026-01-01 00:00:00",
    worldName: null,
    locationName: null,
    encryptionLevel: "none",
    participantCount: 0,
    lastMessage,
  },];
}

describe("shortcode-emoji (server fallback)", () => {
  test("allowlisted codes render", () => {
    expect(EMOJI_SHORTCODES["fire"],).toBe("🔥",);
    expect(renderShortcodes("lit :fire:",),).toBe("lit 🔥",);
  });

  test("unknown codes stay literal", () => {
    expect(renderShortcodes("a :nope: b",),).toBe("a :nope: b",);
  });

  test("code spans are exempt", () => {
    expect(renderShortcodes("`:fire:`",),).toBe("`:fire:`",);
  });

  test("export HTML substitutes allowlisted codes", () => {
    const out = formatHtml(chat, [message("lit :fire:",),],);
    expect(out,).toContain("lit 🔥",);
    expect(out,).not.toContain(":fire:",);
  });

  test("export HTML leaves unknown codes literal", () => {
    const out = formatHtml(chat, [message("a :nope: b",),],);
    expect(out,).toContain("a :nope: b",);
  });

  test("chat-list preview substitutes allowlisted codes", () => {
    const out = renderChatListItems(row("lit :fire:",),);
    expect(out,).toContain("lit 🔥",);
  });

  test("chat-list escapes a hostile chat id in attributes and handlers", () => {
    const hostile = `c" onmouseover="alert(1) ';alert(2)//`;
    const out = renderChatListItems(row("hi", hostile,),);
    expect(out.includes(`onmouseover="alert(1)`,),).toBe(false,);
    expect(out,).toContain(`data-testid="chat-card-${escapeHtml(hostile,)}"`,);
    expect(out,).toContain(
      `window.location.assign('/views/chat?chatid=${escapeHtmlAndJsString(encodeURIComponent(hostile,),)}')`,
    );
  });
});
