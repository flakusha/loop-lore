// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import {
  BATTLE_PROSE_BUDGET,
  buildBattleProsePrompt,
  buildBattleSummary,
  generateBattleProse,
  inferBattleWinner,
} from "./summary.js";
import type { BattleWithRoster, } from "./types.js";
import { BattleStatus, } from "./types.js";

function battle(overrides: Partial<BattleWithRoster> = {},): BattleWithRoster {
  return {
    id: "b1",
    chatId: "c1",
    worldId: null,
    status: BattleStatus.Completed,
    round: 3,
    turnIndex: 0,
    combatants: [
      { id: "a", name: "Alice", hp: 20, maxHp: 20, isNpc: false, } as never,
      { id: "o", name: "Orc", hp: 0, maxHp: 20, isNpc: true, } as never,
    ],
    log: [],
    createdBy: "u1",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    endedAt: null,
    ...overrides,
  };
}

describe("buildBattleSummary", () => {
  it("declares party victory with survivors and fallen", () => {
    const s = buildBattleSummary(battle(), "player",);
    expect(s.over,).toBe(true,);
    expect(s.survivors,).toEqual(["Alice",],);
    expect(s.fallen,).toEqual(["Orc",],);
    expect(s.lines[0],).toContain("party win",);
  });

  it("renders abandoned battles without a victor", () => {
    const s = buildBattleSummary(battle({ status: BattleStatus.Abandoned, },), null,);
    expect(s.lines[0],).toBe("**Battle ended.**",);
  });

  it("infers the winner only from a decisive completed roster", () => {
    expect(inferBattleWinner(battle(),),).toBe("player",);
    expect(inferBattleWinner(battle({ status: BattleStatus.Abandoned, },),),).toBeNull();
    expect(inferBattleWinner(battle({ status: BattleStatus.Active, },),),).toBeNull();
    expect(
      inferBattleWinner(battle({
        combatants: [
          { id: "a", name: "Alice", hp: 0, maxHp: 20, isNpc: false, } as never,
          { id: "o", name: "Orc", hp: 5, maxHp: 20, isNpc: true, } as never,
        ],
      },),),
    ).toBe("enemy",);
  });
});

describe("generateBattleProse", () => {
  const summary = buildBattleSummary(battle(), "player",);

  it("returns trimmed prose from the caller", async () => {
    const prose = await generateBattleProse(battle(), summary, async () => "  The orc falls.  ",);
    expect(prose,).toBe("The orc falls.",);
  });

  it("strips code fences and truncates to the character budget", async () => {
    const long = `\`\`\`\n${"x".repeat(BATTLE_PROSE_BUDGET.maxProseChars + 50,)}\n\`\`\``;
    const prose = await generateBattleProse(battle(), summary, async () => long,);
    expect(prose,).toHaveLength(BATTLE_PROSE_BUDGET.maxProseChars,);
  });

  it("falls back to the deterministic summary on caller failure", async () => {
    const prose = await generateBattleProse(battle(), summary, async () => {
      throw new Error("aux down",);
    },);

    expect(prose,).toBeNull();
    expect(summary.prose,).toBeUndefined();
  });

  it("times out a caller that never answers", async () => {
    const prose = await generateBattleProse(
      battle(),
      summary,
      () => new Promise<string | null>(() => {},),
      { timeoutMs: 10, },
    );

    expect(prose,).toBeNull();
  });

  it("rejects empty, whitespace, and non-string output", async () => {
    expect(await generateBattleProse(battle(), summary, async () => "",),).toBeNull();
    expect(await generateBattleProse(battle(), summary, async () => "   ",),).toBeNull();
    expect(
      await generateBattleProse(battle(), summary, async () => 42 as unknown as string,),
    ).toBeNull();
  });

  it("does not call the model for a non-terminal battle", async () => {
    let calls = 0;
    const prose = await generateBattleProse(
      battle({ status: BattleStatus.Active, },),
      summary,
      async () => {
        calls++;
        return "should not run";
      },
    );

    expect(prose,).toBeNull();
    expect(calls,).toBe(0,);
  });

  it("bounds the prompt by log entries and entry length", () => {
    const log = Array.from({ length: BATTLE_PROSE_BUDGET.maxLogEntries + 5, }, (_, i,) => ({
      type: "attack",
      description: `${i}:${"y".repeat(BATTLE_PROSE_BUDGET.maxEntryChars + 20,)}`,
    }),) as never;

    const messages = buildBattleProsePrompt(battle({ log, },), summary,);
    const user = messages[1]?.content ?? "";
    expect(user,).not.toContain("- 0:",); // oldest entries dropped
    expect(user,).toContain("- 5:",); // first kept entry
    expect(user,).toContain(`- ${BATTLE_PROSE_BUDGET.maxLogEntries + 4}:`,); // newest kept
    expect(user,).not.toContain("y".repeat(BATTLE_PROSE_BUDGET.maxEntryChars + 1,),);
  });
});
