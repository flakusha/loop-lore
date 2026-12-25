// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { BattleLogOverlay, } from "./battle-log-overlay";
import type { BattleCardEntry, } from "./chat/battle-types";
import { visibleWidth, } from "./pi";
import { stripAnsi, } from "./test-support";

const UP = "\x1b[A";
const DOWN = "\x1b[B";
const PAGE_UP = "\x1b[5~";
const PAGE_DOWN = "\x1b[6~";
const HOME = "\x1b[H";
const END = "\x1b[F";

function entry(index: number, logRows = 2,): BattleCardEntry {
  return {
    battleId: `battle-${index}`,
    messageText: `message ${index}`,
    summary: {
      battleId: `battle-${index}`,
      over: true,
      winner: index % 2 === 0 ? "player" : "enemy",
      rounds: index + 1,
      survivors: [],
      fallen: [],
      lines: ["**Combat over - the party win!**", `Rounds: ${index + 1} - Combatants: 2 - Survivors: 1`,],
      prose: "The dust settles.",
    },
    log: Array.from({ length: logRows, }, (_, row,) => ({
      type: "attack",
      description: `entry ${row} of battle ${index}`,
      critical: false,
    }),),
    createdAt: index,
  };
}

function build(entries: BattleCardEntry[], viewportRows = 20,): BattleLogOverlay {
  return new BattleLogOverlay({ entries: () => entries, getViewportRows: () => viewportRows, },);
}

describe("BattleLogOverlay", () => {
  it("renders the empty hint and refuses to open without remembered battles", () => {
    const overlay = build([],);
    overlay.show();
    expect(overlay.isVisible(),).toBe(false,);
    expect(stripAnsi(overlay.render(80,).join("\n",),),).toContain("No battle log available",);
  });

  it("fills the viewport and never overflows the width", () => {
    const overlay = build([entry(0, 20,),], 20,);
    overlay.show();
    for (const width of [20, 40, 80, 200,]) {
      const rows = overlay.render(width,);
      expect(rows,).toHaveLength(20,);
      for (const row of rows) {
        expect(visibleWidth(stripAnsi(row,),),).toBeLessThanOrEqual(width,);
      }
    }
  });

  it("titles the current battle and cycles with ] and [", () => {
    const overlay = build([entry(0,), entry(1,),],);
    overlay.show();
    expect(stripAnsi(overlay.render(80,)[0]!,),).toContain("Battle result 1 of 2",);
    overlay.handleInput("]",);
    expect(stripAnsi(overlay.render(80,)[0]!,),).toContain("Battle result 2 of 2",);
    overlay.handleInput("[",);
    expect(stripAnsi(overlay.render(80,)[0]!,),).toContain("Battle result 1 of 2",);
  });

  it("scrolls with the transcript keys and clamps at both ends", () => {
    const overlay = build([entry(0, 60,),], 10,);
    overlay.show();
    overlay.render(80,);
    expect(overlay.scroll.getScrollOffset(),).toBe(0,);

    overlay.handleInput(DOWN,);
    expect(overlay.scroll.getScrollOffset(),).toBe(1,);
    overlay.handleInput(PAGE_DOWN,);
    expect(overlay.scroll.getScrollOffset(),).toBe(11,);
    overlay.handleInput(PAGE_UP,);
    expect(overlay.scroll.getScrollOffset(),).toBe(1,);
    overlay.handleInput(END,);
    expect(overlay.scroll.getScrollOffset(),).toBe(overlay.scroll.getMaxScrollOffset(),);
    overlay.handleInput(UP,);
    expect(overlay.scroll.getScrollOffset(),).toBe(overlay.scroll.getMaxScrollOffset() - 1,);
    overlay.handleInput(HOME,);
    expect(overlay.scroll.getScrollOffset(),).toBe(0,);
  });

  it("keeps its viewport when re-rendered at the same width", () => {
    const overlay = build([entry(0, 60,),], 10,);
    overlay.show();
    overlay.render(80,);
    overlay.handleInput(PAGE_DOWN,);
    const offset = overlay.scroll.getScrollOffset();
    overlay.render(80,);
    expect(overlay.scroll.getScrollOffset(),).toBe(offset,);
  });

  it("dismisses once and reports the state change", () => {
    const overlay = build([entry(0,),],);
    overlay.show();
    expect(overlay.dismiss(),).toBe(true,);
    expect(overlay.isVisible(),).toBe(false,);
    expect(overlay.dismiss(),).toBe(false,);
  });

  it("asks the owner for the current battle log on open and on cycle", () => {
    const requested: string[] = [];
    const overlay = new BattleLogOverlay({
      entries: () => [entry(0,), entry(1,),],
      onOpenBattle: (battleId,) => requested.push(battleId,),
    },);

    overlay.show();
    expect(requested,).toEqual(["battle-0",],);
    overlay.handleInput("]",);
    expect(requested,).toEqual(["battle-0", "battle-1",],);
  });

  it("renders the lazily loaded payload instead of the text summary", () => {
    const overlay = new BattleLogOverlay({
      entries: () => [entry(0, 0,),],
      logState: () => ({
        status: "loaded",
        payload: {
          battleId: "battle-0",
          battle: {
            id: "battle-0",
            status: "completed",
            round: 2,
            log: [{ type: "attack", description: "fetched hit", critical: false, },],
          },
          summary: {
            battleId: "battle-0",
            over: true,
            winner: "player",
            rounds: 2,
            survivors: [],
            fallen: [],
            lines: ["**Fetched summary**",],
          },
        },
      }),
    },);

    overlay.show();
    const text = stripAnsi(overlay.render(80,).join("\n",),);
    expect(text,).toContain("Fetched summary",);
    expect(text,).toContain("fetched hit",);
  });

  it("shows a loading line while the payload is in flight", () => {
    const overlay = new BattleLogOverlay({
      entries: () => [entry(0, 0,),],
      logState: () => ({ status: "loading", }),
    },);

    overlay.show();
    expect(stripAnsi(overlay.render(80,).join("\n",),),).toContain("Loading battle log",);
  });

  it("keeps the text card and shows one muted line when the fetch failed", () => {
    const overlay = new BattleLogOverlay({
      entries: () => [entry(0, 0,),],
      logState: () => ({ status: "failed", message: "HTTP 404", }),
    },);

    overlay.show();
    const text = stripAnsi(overlay.render(80,).join("\n",),);
    expect(text,).toContain("Combat over - the party win!",);
    expect(text,).toContain("Battle log unavailable (HTTP 404)",);
  });

  it("wraps inside the scrollbar column so narrow rows keep their last cell", () => {
    const wide = entry(0, 0,);
    wide.log = [{ type: "attack", description: "x".repeat(120,), critical: false, },];
    const overlay = build([wide,], 5,);
    overlay.show();
    // First render fills the viewport; END then scrolls to the log at the bottom.
    overlay.render(24,);
    overlay.handleInput(END,);
    const text = stripAnsi(overlay.render(24,).join("\n",),);
    const xRows = text.split("\n",).filter((row,) => row.includes("x",));
    expect(xRows.length,).toBeGreaterThan(0,);
    // Without the scrollbar column reserved, each row loses its last cell to
    // a truncation ellipsis (at most 16 x per row).
    expect(xRows.some((row,) => row.includes("…",)),).toBe(false,);
    expect(xRows.some((row,) => row.includes("x".repeat(17,),)),).toBe(true,);
  });
});
