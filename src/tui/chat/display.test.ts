// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for tui/chat/display.ts — formatMessageLine renders full blessed
 * markup (wrapping happens at render time) with the actor name when present,
 * falling back to the role, and wrapTaggedLines reflows rows by display width.
 */
import { describe, expect, it, } from "bun:test";
import { tagsToAnsi, } from "../ansi";
import { visibleWidth, } from "../pi";
import { formatMessageLine, wrapTaggedLines, } from "./display";
import type { ChatMessage, } from "./types";

function msg(overrides: Partial<ChatMessage> = {},): ChatMessage {
  return {
    id: "m1",
    role: "user",
    content: "hi",
    ...overrides,
  };
}

function stripStyle(row: string,): string {
  return tagsToAnsi(row,).replace(/\x1b\[[0-9;]*m/g, "",);
}

function hasLoneSurrogate(text: string,): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i,);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1,);
      if (next < 0xdc00 || next > 0xdfff) { return true; }
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }

  return false;
}

describe("formatMessageLine", () => {
  it("renders the actor name when present", () => {
    const out = formatMessageLine(msg({ actorName: "Alice", content: "hello", },),);
    expect(out,).toBe("{bold}Alice{/bold}: hello",);
  });

  it("falls back to role when actorName is absent", () => {
    const out = formatMessageLine(msg({ role: "assistant", content: "yo", },),);
    expect(out,).toBe("{bold}assistant{/bold}: yo",);
  });

  it("falls back to role when actorName is empty string (falsy)", () => {
    const out = formatMessageLine(msg({ actorName: "", role: "user", content: "", },),);
    expect(out,).toBe("{bold}user{/bold}: ",);
  });

  it("prefers actorName over role when both set", () => {
    const out = formatMessageLine(msg({ actorName: "Bob", role: "user", content: "yo", },),);
    expect(out,).toBe("{bold}Bob{/bold}: yo",);
  });

  it("keeps full content beyond 200 columns without an ellipsis", () => {
    const prefix = "{bold}user{/bold}: ";
    const content = "y".repeat(250,);
    const out = formatMessageLine(msg({ content, },),);
    expect(out,).toBe(`${prefix}${content}`,);
    expect(out.endsWith("...",),).toBe(false,);
  });

  it("handles empty content", () => {
    const out = formatMessageLine(msg({ content: "", },),);
    expect(out,).toBe("{bold}user{/bold}: ",);
  });

  // --- Markup escaping tests ---

  it("escapes braces in actorName so they render literally", () => {
    const out = formatMessageLine(msg({ actorName: "{bold}Alice{/bold}", content: "hi", },),);
    expect(out,).toBe("{bold}{open}bold{close}Alice{open}/bold{close}{/bold}: hi",);
  });

  it("escapes braces in role so they render literally", () => {
    const out = formatMessageLine(msg({ role: "{red-fg}user{/red-fg}", content: "hi", },),);
    expect(out,).toBe("{bold}{open}red-fg{close}user{open}/red-fg{close}{/bold}: hi",);
  });

  it("escapes braces in content so they render literally", () => {
    const out = formatMessageLine(msg({ content: "hello {bold}world{/bold}", },),);
    expect(out,).toContain("{open}bold{close}world{open}/bold{close}",);
    expect(out,).not.toContain("{bold}world{close}",);
  });

  it("escapes both open and close braces", () => {
    const out = formatMessageLine(msg({ content: "}{", },),);
    expect(out,).toContain("{close}",);
    expect(out,).toContain("{open}",);
  });

  it("renders a compact attachment chip with escaped asset id", () => {
    const out = formatMessageLine(msg({
      content: "look",
      attachments: [{ assetId: "asset-{bold}-1234", },],
    },),);

    expect(out,).toBe("{bold}user{/bold}: look {bold}[1:asset-{open}b]{/bold}",);
  });

  it("formats markdown while preserving the actor prefix and attachment chip", () => {
    const out = formatMessageLine(msg({
      actorName: "Alice",
      content: "**hi** and `code`",
      attachments: [{ assetId: "asset-12345678", },],
    },),);

    expect(out,).toBe(
      "{bold}Alice{/bold}: {bold}hi{/bold} and {magenta-fg}code{/magenta-fg} {bold}[1:asset-12]{/bold}",
    );
  });

  it("never lets markdown escape blessed tags from model output", () => {
    const out = formatMessageLine(msg({ content: "**{red-fg}evil{/red-fg}**", },),);
    expect(out,).toBe("{bold}user{/bold}: {bold}{open}red-fg{close}evil{open}/red-fg{close}{/bold}",);
    expect(stripStyle(out,),).toContain("{red-fg}evil{/red-fg}",);
  });
});

describe("wrapTaggedLines", () => {
  it("splits embedded newlines into separate rows", () => {
    const line = formatMessageLine(msg({ content: "first\nsecond\nthird", },),);
    expect(wrapTaggedLines([line,], 80,),).toEqual([
      "{bold}user{/bold}: first",
      "second",
      "third",
    ],);
  });

  it("splits long lines to the available width without losing words", () => {
    const content = "word ".repeat(20,).trim();
    const rows = wrapTaggedLines([formatMessageLine(msg({ content, },),),], 20,);
    expect(rows.length,).toBeGreaterThan(1,);
    for (const row of rows) {
      expect(visibleWidth(tagsToAnsi(row,),),).toBeLessThanOrEqual(20,);
    }

    expect(rows.map(stripStyle,).join(" ",).replace(/\s+/g, " ",).trim(),).toBe(`user: ${content}`,);
  });

  it("hard-breaks long words between glyphs without exceeding width", () => {
    const content = "x".repeat(25,);
    const rows = wrapTaggedLines([content,], 10,);
    expect(rows.length,).toBe(3,);
    for (const row of rows) {
      expect(visibleWidth(row,),).toBeLessThanOrEqual(10,);
    }

    expect(rows.join("",),).toBe(content,);
  });

  it("never splits a surrogate pair or a wide CJK glyph across rows", () => {
    const content = "a".repeat(6,) + "\u{1F389}" + "\u{65E5}\u{672C}";
    const rows = wrapTaggedLines([content,], 5,);
    expect(rows.length,).toBeGreaterThan(1,);
    for (const row of rows) {
      expect(visibleWidth(row,),).toBeLessThanOrEqual(5,);
      expect(hasLoneSurrogate(row,),).toBe(false,);
    }

    expect(rows.join("",),).toBe(content,);
  });

  it("re-emits active style tags on each wrapped row", () => {
    const content = "x".repeat(12,);
    const line = `{red-fg}{bold}Alice{/bold}: ${content}{/red-fg}`;
    const rows = wrapTaggedLines([line,], 10,);
    expect(rows.length,).toBeGreaterThan(1,);
    for (const row of rows) {
      expect(visibleWidth(tagsToAnsi(row,),),).toBeLessThanOrEqual(10,);
      expect(row,).toContain("{red-fg}",);
      expect(row,).toContain("{/red-fg}",);
      expect(tagsToAnsi(row,),).not.toContain("{red-fg}",);
    }

    const xs = rows.map(stripStyle,).join("",).replace(/[^x]/g, "",);
    expect(xs.length,).toBe(content.length,);
  });

  it("wraps long content while keeping the attachment chip intact", () => {
    const line = formatMessageLine(msg({
      content: "x".repeat(250,),
      attachments: [{ assetId: "asset-1234", },],
    },),);

    const rows = wrapTaggedLines([line,], 40,);
    for (const row of rows) {
      expect(visibleWidth(tagsToAnsi(row,),),).toBeLessThanOrEqual(40,);
    }

    expect(rows.some((row,) => stripStyle(row,).includes("[1:asset-12]",)),).toBe(true,);
  });
});
