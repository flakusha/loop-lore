// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * MenuList: the shared list component behind the chat picker, harness and
 * models overlays. Pure component — render(width) + handleInput(raw keys).
 */
import { beforeAll, describe, expect, it, } from "bun:test";
import { MenuList, } from "./menu";
import { initThemeSync, theme, } from "./pi";
import { stripAnsi, } from "./test-support";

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
