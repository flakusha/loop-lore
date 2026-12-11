// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pins the canonical frontend `escapeHtml` byte-for-byte against
 * `Bun.escapeHTML`. The helper itself is browser code and must never
 * reference `Bun` — this test (which runs under bun) is the equivalence
 * contract for the `TASK-adopt-bun-escapehtml-for-xss-prevention` ticket.
 */
import { describe, expect, test, } from "bun:test";
import { escapeHtml, } from "../utils/html-escape";

const FIXTURES: string[] = [
  "",
  "plain text",
  "& < > ' \"",
  "&amp; &lt; &gt; &quot; &#39; &#x27;",
  `x" onerror="alert(1)`,
  `x' onload='alert(1)`,
  "</script><script>alert(1)</script>",
  "back`tick and \\ backslash",
  "newline\nand\ttab",
  "unicode 世界 🌍",
  "&".repeat(50,),
  "a&r&amp;b",
  "<b>bold</b> & 'quoted' \"attr\"",
];

describe("frontend escapeHtml / Bun.escapeHTML equivalence", () => {
  for (const fixture of FIXTURES) {
    test(`matches Bun.escapeHTML for ${JSON.stringify(fixture.slice(0, 30,),)}`, () => {
      expect(escapeHtml(fixture,),).toBe(Bun.escapeHTML(fixture,),);
    });
  }

  test("matches Bun.escapeHTML for randomized strings", () => {
    const chars = "&<>'\"`\\/;=abcdefghijklmnopqrstuvwxyz0123456789 \n\t世界";
    for (let i = 0; i < 500; i++) {
      let s = "";
      const len = 1 + Math.floor(Math.random() * 40,);
      for (let j = 0; j < len; j++) {
        s += chars[Math.floor(Math.random() * chars.length,)];
      }

      expect(escapeHtml(s,),).toBe(Bun.escapeHTML(s,),);
    }
  });

  test("matches Bun.escapeHTML for every ASCII code unit", () => {
    for (let i = 0; i <= 255; i++) {
      const ch = String.fromCharCode(i,);
      expect(escapeHtml(ch,),).toBe(Bun.escapeHTML(ch,),);
    }
  });
});
