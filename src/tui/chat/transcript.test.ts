// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TranscriptPane: the scrolled-to-top hook that drives earlier-page loading.
 * Pure component — no network, no shell.
 */
import { describe, expect, it, } from "bun:test";

import { TranscriptPane, } from "./transcript";

const UP = "\x1b[A";
const DOWN = "\x1b[B";
const PAGE_UP = "\x1b[5~";

function pane(rows: number,): TranscriptPane {
  const pane = new TranscriptPane();
  pane.setHeight(2,);
  pane.scroll.setLines(Array.from({ length: rows, }, (_, i,) => `row ${i}`,),);
  return pane;
}

describe("TranscriptPane", () => {
  it("calls onReachTop only when a scroll-up key is pressed at the first row", () => {
    let reached = 0;
    const atTop = pane(10,);
    atTop.scroll.scrollToTop();
    atTop.onReachTop = () => reached++;

    atTop.handleInput(UP,);
    expect(reached,).toBe(1,);

    // Away from the first row the up key only scrolls; it is not a top hit.
    atTop.handleInput(DOWN,);
    atTop.handleInput(UP,);
    expect(reached,).toBe(1,);

    atTop.handleInput(PAGE_UP,);
    expect(reached,).toBe(2,);
  });

  it("does not call onReachTop while scrolled away from the first row", () => {
    let reached = 0;
    const scrolled = pane(50,);
    scrolled.onReachTop = () => reached++;
    scrolled.handleInput(UP,);
    expect(reached,).toBe(0,);
  });

  it("works without a listener", () => {
    const bare = pane(10,);
    bare.scroll.scrollToTop();
    expect(() => bare.handleInput(UP,)).not.toThrow();
  });
});

describe("TranscriptPane navigation keys", () => {
  it("g/G jump to the first and last row", () => {
    const p = new TranscriptPane();
    p.setHeight(10,);
    p.scroll.setLines(Array.from({ length: 40, }, (_, i,) => `row ${i}`,),);
    p.handleInput("g",);
    expect(p.scroll.getScrollOffset(),).toBe(0,);
    p.handleInput("G",);
    expect(p.scroll.getScrollOffset(),).toBe(30,);
  });

  it("u/d scroll by half the viewport height", () => {
    const p = new TranscriptPane();
    p.setHeight(10,);
    p.scroll.setLines(Array.from({ length: 40, }, (_, i,) => `row ${i}`,),);
    p.scroll.setScrollOffset(20,);
    p.handleInput("u",);
    expect(p.scroll.getScrollOffset(),).toBe(15,);
    p.handleInput("d",);
    expect(p.scroll.getScrollOffset(),).toBe(20,);
    p.handleInput("d",);
    expect(p.scroll.getScrollOffset(),).toBe(25,);
  });

  it("fires copy and selection callbacks for y/Y/[/] without scrolling", () => {
    const p = pane(20,);
    const events: string[] = [];
    p.onCopyMessage = () => events.push("message",);
    p.onCopyTranscript = () => events.push("transcript",);
    p.onSelectPrevious = () => events.push("prev",);
    p.onSelectNext = () => events.push("next",);
    const before = p.scroll.getScrollOffset();
    for (const key of ["y", "Y", "[", "]",]) { p.handleInput(key,); }
    expect(events,).toEqual(["message", "transcript", "prev", "next",],);
    expect(p.scroll.getScrollOffset(),).toBe(before,);
  });

  it("g/G also fire selection callbacks and g still triggers onReachTop at the top", () => {
    const p = pane(10,);
    const events: string[] = [];
    p.onSelectFirst = () => events.push("first",);
    p.onSelectLast = () => events.push("last",);
    p.onReachTop = () => events.push("top",);
    p.scroll.scrollToTop();
    p.handleInput("g",);
    p.handleInput("G",);
    expect(events,).toEqual(["first", "top", "last",],);
  });
});
