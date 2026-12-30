// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * MenuList: the shared list component behind the chat picker, harness and
 * models overlays. Pure component — render(width) + handleInput(raw keys).
 */
import { beforeAll, describe, expect, it, } from "bun:test";
import { tagsToAnsi, } from "./ansi";
import { MenuList, } from "./menu";
import { initThemeSync, theme, } from "./pi";
import { stripAnsi, } from "./test-support";

/** Convert blessed tags and ANSI to plain text for assertions. */
function plain(row: string,): string {
  return stripAnsi(tagsToAnsi(row,),);
}

beforeAll(() => {
  initThemeSync();
},);

const UP = "\x1b[A";
const DOWN = "\x1b[B";
const ENTER = "\r";
const HOME = "\x1b[H";
const END = "\x1b[F";
const PAGE_UP = "\x1b[5~";
const PAGE_DOWN = "\x1b[6~";

function build(rows: string[], onSelect: (index: number,) => void = () => {},): MenuList {
  return new MenuList({ rows: () => rows, onSelect, vi: true, },);
}

describe("MenuList", () => {
  it("renders rows with a cursor marker and no marker on the rest", () => {
    const menu = build(["one", "two",],);
    const rows = menu.render(20,) as string[];
    expect(rows,).toHaveLength(2,);
    expect(stripAnsi(rows[0]!,),).toContain("> one",);
    expect(stripAnsi(rows[1]!,),).toContain("  two",);
  });

  it("highlights the cursor row across the full width", () => {
    const menu = build(["one",],);
    const [row,] = menu.render(20,) as string[];
    expect(row!,).toContain(theme.getBgAnsi("selectedBg",),);
    expect(row!,).toContain(theme.getFgOnBgAnsi("text", "selectedBg",),);
    expect(stripAnsi(row!,),).toHaveLength(20,);
  });

  it("moves the cursor with arrows and vi keys, wrapping", () => {
    const menu = build(["a", "b", "c",],);
    menu.handleInput(DOWN,);
    expect(menu.getCursor(),).toBe(1,);
    menu.handleInput("j",);
    expect(menu.getCursor(),).toBe(2,);
    menu.handleInput(DOWN,);
    expect(menu.getCursor(),).toBe(0,);
    menu.handleInput(UP,);
    expect(menu.getCursor(),).toBe(2,);
    menu.handleInput("k",);
    expect(menu.getCursor(),).toBe(1,);
  });

  it("reports Enter through onSelect with the cursor row", () => {
    const picked: number[] = [];
    const menu = build(["a", "b",], (index,) => picked.push(index,),);
    menu.handleInput(DOWN,);
    menu.handleInput(ENTER,);
    expect(picked,).toEqual([1,],);
  });

  it("ignores every key while empty", () => {
    const menu = build([],);
    menu.handleInput(DOWN,);
    menu.handleInput(ENTER,);
    expect(menu.getCursor(),).toBe(0,);
    expect(menu.render(10,),).toEqual([],);
  });

  it("windows the viewport around the cursor when rows overflow", () => {
    const rows = Array.from({ length: 30, }, (_, i,) => `row-${i}`,);
    const menu = build(rows,);
    menu.setHeight(5,);
    for (let i = 0; i < 10; i++) {
      menu.handleInput(DOWN,);
    }

    const shown = menu.render(20,) as string[];
    expect(shown,).toHaveLength(5,);
    expect(stripAnsi(shown.at(-1,)!,),).toContain("> row-10",);
  });

  it("clamps setCursor into range and resets on demand", () => {
    const menu = build(["a", "b",],);
    menu.setCursor(9,);
    expect(menu.getCursor(),).toBe(1,);
    menu.resetCursor();
    expect(menu.getCursor(),).toBe(0,);
  });

  it("Home/End/PageUp/PageDown move the cursor with the viewport", () => {
    const rows = Array.from({ length: 30, }, (_, i,) => `row-${i}`,);
    const menu = build(rows,);
    menu.setHeight(5,);
    menu.handleInput(END,);
    expect(menu.getCursor(),).toBe(29,);
    expect(stripAnsi((menu.render(20,) as string[])[0]!,),).toContain("row-25",);
    menu.handleInput(HOME,);
    expect(menu.getCursor(),).toBe(0,);
    expect(stripAnsi((menu.render(20,) as string[])[0]!,),).toContain("> row-0",);
    menu.handleInput(PAGE_DOWN,);
    expect(menu.getCursor(),).toBe(5,);
    menu.handleInput(PAGE_DOWN,);
    expect(menu.getCursor(),).toBe(10,);
    menu.handleInput(PAGE_UP,);
    expect(menu.getCursor(),).toBe(5,);
    expect(stripAnsi((menu.render(20,) as string[])[0]!,),).toContain("> row-5",);
  });
});

describe("MenuList / filter", () => {
  const ESC = "\x1b";
  const BACKSPACE = "\x7f";

  function filterable(rows: string[], onSelect: (index: number,) => void = () => {},): MenuList {
    return new MenuList({ rows: () => rows, onSelect, vi: true, filterable: true, },);
  }

  it("ignores / unless filterable, and ignores action letters outside filter mode", () => {
    const menu = build(["alpha", "beta",],);
    menu.handleInput("/",);
    expect(menu.isFiltering(),).toBe(false,);
    menu.handleInput("q",);
    menu.handleInput("c",);
    expect(menu.getCursor(),).toBe(0,);
    expect(menu.getFilter(),).toBe("",);
  });

  it("starts filter mode on / and matches case-insensitively with tags stripped", () => {
    const menu = filterable([
      "{bold}Alpha{/bold} one",
      "beta {gray-fg}two{/gray-fg}",
      "{red-fg}ALPHA{/red-fg} three",
    ],);

    menu.handleInput("/",);
    expect(menu.isFiltering(),).toBe(true,);
    for (const ch of "aLp") {
      menu.handleInput(ch,);
    }

    expect(menu.getFilter(),).toBe("aLp",);
    const rendered = (menu.render(40,) as string[]).map(plain,);
    expect(rendered[0]!,).toContain("/ aLp (2)",);
    expect(rendered.some((row,) => row.includes("Alpha one",)),).toBe(true,);
    expect(rendered.some((row,) => row.includes("ALPHA three",)),).toBe(true,);
    expect(rendered.some((row,) => row.includes("beta",)),).toBe(false,);
  });

  it("preserves source indices for getCursor and onSelect while navigating matches", () => {
    const picked: number[] = [];
    const menu = filterable(["alpha", "beta", "gamma", "almond", "alphabet",], (index,) => picked.push(index,),);
    menu.handleInput("/",);
    for (const ch of "al") {
      menu.handleInput(ch,);
    }

    // Matches: 0 alpha, 3 almond, 4 alphabet
    expect(menu.getCursor(),).toBe(0,);
    menu.handleInput(DOWN,);
    expect(menu.getCursor(),).toBe(3,);
    menu.handleInput(DOWN,);
    expect(menu.getCursor(),).toBe(4,);
    menu.handleInput(ENTER,);
    expect(picked,).toEqual([4,],);
    menu.handleInput(UP,);
    expect(menu.getCursor(),).toBe(3,);
    menu.handleInput(ENTER,);
    expect(picked,).toEqual([4, 3,],);
  });

  it("treats q, a, /, c, r as filter text and backspace as editing", () => {
    const picked: number[] = [];
    const menu = filterable(["q / c r", "other",], (index,) => picked.push(index,),);
    menu.handleInput("/",);
    for (const ch of "q/a/c/r") {
      menu.handleInput(ch,);
    }

    expect(menu.getFilter(),).toBe("q/a/c/r",);
    expect(picked,).toEqual([],);
    expect(menu.getCursor(),).toBe(0,);
    menu.handleInput(BACKSPACE,);
    expect(menu.getFilter(),).toBe("q/a/c/",);
    menu.handleInput(BACKSPACE,);
    expect(menu.getFilter(),).toBe("q/a/c",);
    expect(menu.render(30,)[0]!,).not.toContain("other",);
  });

  it("Esc clears the filter and exits mode while keeping the highlighted source row", () => {
    const menu = filterable(["alpha", "beta", "gamma",],);
    menu.handleInput("/",);
    for (const ch of "a") {
      menu.handleInput(ch,);
    }

    menu.handleInput(DOWN,);
    menu.handleInput(DOWN,);
    expect(menu.getCursor(),).toBe(2,); // gamma
    menu.handleInput(ESC,);
    expect(menu.isFiltering(),).toBe(false,);
    expect(menu.getFilter(),).toBe("",);
    expect(menu.getCursor(),).toBe(2,);
    expect(menu.render(30,),).toHaveLength(3,);
  });

  it("renders a compact filter line and zero matches without crashing or selecting", () => {
    const picked: number[] = [];
    const menu = filterable(["alpha", "beta",], (index,) => picked.push(index,),);
    menu.handleInput("/",);
    for (const ch of "zzz") {
      menu.handleInput(ch,);
    }

    expect(menu.isFiltering(),).toBe(true,);
    expect(menu.getCursor(),).toBe(0,);
    expect(menu.render(30,),).toHaveLength(1,);
    expect(plain(menu.render(30,)[0]!,),).toContain("/ zzz (0)",);
    menu.handleInput(ENTER,);
    menu.handleInput(DOWN,);
    expect(picked,).toEqual([],);
    expect(menu.getCursor(),).toBe(0,);
  });

  it("reserves the filter line from the viewport so windowing stays bounded", () => {
    const rows = Array.from({ length: 30, }, (_, i,) => `a-row-${i}`,);
    const menu = filterable(rows,);
    menu.setHeight(5,);
    menu.handleInput("/",);
    expect(menu.render(30,),).toHaveLength(5,); // 1 filter line + 4 rows
    for (const ch of "row-2") {
      menu.handleInput(ch,);
    }

    const shown = (menu.render(30,) as string[]).map(plain,);
    expect(shown,).toHaveLength(5,);
    expect(shown[0]!,).toContain("/ row-2 (11)",);
    expect(shown.some((row,) => row.includes("> a-row-2",)),).toBe(true,);
    menu.handleInput(DOWN,);
    expect(menu.getCursor(),).toBe(20,);
    let next = (menu.render(30,) as string[]).map(plain,);
    expect(next,).toHaveLength(5,);
    expect(next.some((row,) => row.includes("> a-row-20",)),).toBe(true,);
    menu.handleInput(DOWN,);
    expect(menu.getCursor(),).toBe(21,);
    next = (menu.render(30,) as string[]).map(plain,);
    expect(next,).toHaveLength(5,);
    expect(next.some((row,) => row.includes("> a-row-21",)),).toBe(true,);
  });
});
