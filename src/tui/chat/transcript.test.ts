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
