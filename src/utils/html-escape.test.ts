// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { escapeHtml, escapeSvgText, } from "./html-escape";

describe("escapeHtml", () => {
  test("escapes each of the five HTML-sensitive characters", () => {
    expect(escapeHtml("&",),).toBe("&amp;",);
    expect(escapeHtml("<",),).toBe("&lt;",);
    expect(escapeHtml(">",),).toBe("&gt;",);
    expect(escapeHtml('"',),).toBe("&quot;",);
    expect(escapeHtml("'",),).toBe("&#x27;",);
  });

  test("escapes a mixed string without re-encoding its own entities", () => {
    expect(escapeHtml(`<a href="x">&'</a>`,),).toBe(`&lt;a href=&quot;x&quot;&gt;&amp;&#x27;&lt;/a&gt;`,);
  });

  test("leaves plain text untouched", () => {
    expect(escapeHtml("",),).toBe("",);
    expect(escapeHtml("plain 世界 🌍",),).toBe("plain 世界 🌍",);
  });
});

describe("escapeSvgText", () => {
  test("escapes the four XML-sensitive characters", () => {
    expect(escapeSvgText("&",),).toBe("&amp;",);
    expect(escapeSvgText("<",),).toBe("&lt;",);
    expect(escapeSvgText(">",),).toBe("&gt;",);
    expect(escapeSvgText('"',),).toBe("&quot;",);
  });

  test("leaves apostrophes and plain text untouched", () => {
    expect(escapeSvgText(`<a>&"'`,),).toBe(`&lt;a&gt;&amp;&quot;'`,);
    expect(escapeSvgText("O'Brien 世界",),).toBe("O'Brien 世界",);
    expect(escapeSvgText("",),).toBe("",);
  });

  test("does not double-encode already-escaped entities", () => {
    expect(escapeSvgText("&amp;",),).toBe("&amp;amp;",);
    expect(escapeSvgText("&lt;tag&gt;&quot;x&quot;",),).toBe(
      "&amp;lt;tag&amp;gt;&amp;quot;x&amp;quot;",
    );
  });

  test("escapes mixed raw content in one pass", () => {
    expect(escapeSvgText(`a & b < c > "d" 'e'`,),).toBe(
      "a &amp; b &lt; c &gt; &quot;d&quot; 'e'",
    );
  });
});
