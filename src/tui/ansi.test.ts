// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * tagsToAnsi: the render-boundary converter for the blessed-tagged strings the
 * display formatters emit. Pure string work — no terminal needed.
 */
import { beforeAll, describe, expect, it, } from "bun:test";
import { noColor, tagsToAnsi, themeFgAnsi, } from "./ansi";
import { initThemeSync, theme, } from "./pi";

beforeAll(() => {
  initThemeSync();
},);

describe("tagsToAnsi", () => {
  it("converts bold and italic", () => {
    expect(tagsToAnsi("{bold}hi{/bold}",),).toBe("\x1b[1mhi\x1b[22m",);
    expect(tagsToAnsi("{italic}x{/italic}",),).toBe("\x1b[3mx\x1b[23m",);
  });

  it("converts every foreground color in use", () => {
    expect(tagsToAnsi("{red-fg}e{/red-fg}",),).toBe(`${theme.getFgAnsi("error",)}e\x1b[39m`,);
    expect(tagsToAnsi("{green-fg}o{/green-fg}",),).toBe(`${theme.getFgAnsi("success",)}o\x1b[39m`,);
    expect(tagsToAnsi("{yellow-fg}w{/yellow-fg}",),).toBe(`${theme.getFgAnsi("warning",)}w\x1b[39m`,);
    expect(tagsToAnsi("{blue-fg}b{/blue-fg}",),).toBe(`${theme.getFgAnsi("border",)}b\x1b[39m`,);
    expect(tagsToAnsi("{magenta-fg}m{/magenta-fg}",),).toBe(`${theme.getFgAnsi("mdCode",)}m\x1b[39m`,);
    expect(tagsToAnsi("{cyan-fg}c{/cyan-fg}",),).toBe(`${theme.getFgAnsi("accent",)}c\x1b[39m`,);
    expect(tagsToAnsi("{white-fg}W{/white-fg}",),).toBe(`${theme.getFgAnsi("text",)}W\x1b[39m`,);
    expect(tagsToAnsi("{gray}g{/gray}",),).toBe(`${theme.getFgAnsi("muted",)}g\x1b[39m`,);
    expect(tagsToAnsi("{gray-fg}g{/gray-fg}",),).toBe(`${theme.getFgAnsi("muted",)}g\x1b[39m`,);
  });

  it("maps the picker's compound bold-fg3 tag", () => {
    expect(tagsToAnsi("{bold-fg3}[pinned]{/bold-fg3}",),)
      .toBe(`\x1b[1m${theme.getFgAnsi("warning",)}[pinned]\x1b[22m\x1b[39m`,);
  });

  it("reads foreground SGR from the active theme token", () => {
    expect(themeFgAnsi("error",),).toBe(theme.getFgAnsi("error",),);
    expect(themeFgAnsi("accent",),).toBe(theme.getFgAnsi("accent",),);
  });

  it("unescapes {open}/{close} back to literal braces", () => {
    expect(tagsToAnsi("{open}bold{close}",),).toBe("{bold}",);
    expect(tagsToAnsi("a {close} b",),).toBe("a } b",);
  });

  it("leaves closed {open}/{close} markers untouched", () => {
    expect(tagsToAnsi("{/open}",),).toBe("{/open}",);
    expect(tagsToAnsi("{/close}",),).toBe("{/close}",);
  });

  it("strips unknown tags like blessed's parser", () => {
    expect(tagsToAnsi("{nope}x{/nope}",),).toBe("x",);
  });

  it("renders escaped untrusted tag text literally, without ANSI", () => {
    const escaped = "{open}red-fg{close}injected{open}/red-fg{close}";
    expect(tagsToAnsi(escaped,),).toBe("{red-fg}injected{/red-fg}",);
  });

  it("drops every style tag when NO_COLOR is set", () => {
    const saved = process.env.NO_COLOR;
    process.env.NO_COLOR = "1";
    try {
      expect(noColor(),).toBe(true,);
      expect(tagsToAnsi("{red-fg}x{/red-fg} {bold}b{/bold}",),).toBe("x b",);
      expect(themeFgAnsi("error",),).toBe("",);
    } finally {
      if (saved === undefined) { delete process.env.NO_COLOR; }
      else { process.env.NO_COLOR = saved; }
    }

    expect(noColor(),).toBe(Boolean(saved,),);
  });
});
