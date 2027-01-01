// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Tests for markdown-lite transcript formatting and markup escaping. */
import { describe, expect, it, } from "bun:test";
import { tagsToAnsi, } from "../ansi";
import { escapeMarkup, } from "../markup";
import { formatMarkdown, } from "./markdown";

describe("formatMarkdown", () => {
  it("leaves plain text unchanged", () => {
    expect(formatMarkdown("just text\nsecond line",),).toBe("just text\nsecond line",);
    expect(formatMarkdown("",),).toBe("",);
  });

  it("formats inline bold, italics and code", () => {
    expect(formatMarkdown("a **bold** and *italic* and `code`",),).toBe(
      "a {bold}bold{/bold} and {italic}italic{/italic} and {magenta-fg}code{/magenta-fg}",
    );
  });

  it("formats headings and lists", () => {
    const out = formatMarkdown("# Title\n\n- one\n- two\n\n1. first\n2. second",);
    expect(out,).toContain("{bold}{cyan-fg}# Title{/cyan-fg}{/bold}",);
    expect(out,).toContain("- one",);
    expect(out,).toContain("- two",);
    expect(out,).toContain("1. first",);
    expect(out,).toContain("2. second",);
  });

  it("renders fenced code as distinct gray lines preserving indentation/newlines", () => {
    const out = formatMarkdown("```ts\n  const x = 1;\n  return x;\n```",);
    expect(out,).toBe(
      [
        "{gray-fg}``` ts{/gray-fg}",
        "{gray-fg}  const x = 1;{/gray-fg}",
        "{gray-fg}  return x;{/gray-fg}",
        "{gray-fg}```{/gray-fg}",
      ].join("\n",),
    );
  });

  it("escapes blessed tags, control bytes and HTML from model output", () => {
    const out = formatMarkdown("**{bold}evil{/bold}** <script>x</script> \x1b[31m",);
    expect(out,).not.toContain("{bold}evil{/bold}",);
    expect(out,).toContain("{open}bold{close}evil{open}/bold{close}",);
    expect(out,).toContain("<script>x</script>",);
    expect(out,).not.toContain("\x1b[31m",);
    expect(tagsToAnsi(out,),).not.toContain("\x1b[31m",);
  });

  it("shows link text only, without URLs or auto-open", () => {
    expect(formatMarkdown("[click me](https://example.invalid)",),).toBe("click me",);
  });

  it("bounds pathological input with a plain escaped fallback", () => {
    const huge = "a".repeat(70 * 1024,) + " {bold}";
    const out = formatMarkdown(huge,);
    expect(out,).toBe(escapeMarkup(huge,),);
  });
});
