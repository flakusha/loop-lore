// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import type { BattleLogEntryView, BattleSummaryView, } from "../../frontend/battle/commands";
import type { BattleSummaryPayload, } from "./battle-types";
import { parseBattleActionPayload, } from "./battle-types";

function summary(overrides: Partial<BattleSummaryPayload> = {},): BattleSummaryPayload {
  return {
    battleId: "battle-1",
    over: true,
    winner: "player",
    rounds: 3,
    survivors: ["Hero",],
    fallen: ["Ogre",],
    lines: ["**Combat over - the party win!**", "Rounds: 3 - Combatants: 2 - Survivors: 1",],
    ...overrides,
  };
}

const logEntry = {
  type: "attack",
  description: "Hero hits the Ogre",
  damage: 7,
  critical: false,
  roll: { natural: 15, modifier: 4, total: 19, dc: 14, hit: true, criticalMiss: false, },
};

it("keeps the local mirrors assignable to the canonical frontend views", () => {
  const canonicalSummary: BattleSummaryView = summary();
  const canonicalLog: BattleLogEntryView = logEntry;
  expect(canonicalSummary.battleId,).toBe("battle-1",);
  expect(canonicalLog.type,).toBe("attack",);
});

describe("parseBattleActionPayload", () => {
  it("accepts the canonical terminal payload and keeps summary plus log", () => {
    const payload = parseBattleActionPayload({
      battleId: "battle-1",
      battle: { id: "battle-1", status: "completed", round: 3, log: [logEntry,], },
      summary: summary(),
    },);

    expect(payload?.battleId,).toBe("battle-1",);
    expect(payload?.summary?.winner,).toBe("player",);
    expect(payload?.battle?.log,).toEqual([logEntry,],);
  });

  it("accepts an active payload that carries only the battle view", () => {
    const payload = parseBattleActionPayload({
      battle: { id: "battle-2", status: "active", round: 1, log: [], },
    },);

    expect(payload,).toEqual({
      battleId: "battle-2",
      battle: { id: "battle-2", status: "active", round: 1, log: [], },
    },);
  });

  it("rejects non-object payloads", () => {
    for (const value of [null, undefined, 42, "battle", [], true,]) {
      expect(parseBattleActionPayload(value,),).toBeNull();
    }
  });

  it("rejects an object with neither a usable battle nor a summary", () => {
    expect(parseBattleActionPayload({ battleId: "battle-1", },),).toBeNull();
    expect(parseBattleActionPayload({},),).toBeNull();
  });

  it("drops a malformed summary but keeps the valid battle view", () => {
    const payload = parseBattleActionPayload({
      battle: { id: "battle-3", status: "completed", round: 2, log: [], },
      summary: summary({ rounds: "3" as unknown as number, },),
    },);

    expect(payload?.battle?.id,).toBe("battle-3",);
    expect(payload?.summary,).toBeUndefined();
  });

  it("rejects a summary with an unknown winner or non-string name arrays", () => {
    const badWinner = { ...summary(), winner: "draw", };
    const badNames = { ...summary(), survivors: [1, 2,], };
    expect(parseBattleActionPayload({ summary: badWinner, },)?.summary,).toBeUndefined();
    expect(parseBattleActionPayload({ summary: badNames, },)?.summary,).toBeUndefined();
  });

  it("keeps valid log entries and drops malformed ones", () => {
    const payload = parseBattleActionPayload({
      battle: {
        id: "battle-4",
        status: "active",
        round: 1,
        log: [logEntry, { type: "attack", description: "no critical flag", }, null, "nope",],
      },
    },);

    expect(payload?.battle?.log,).toEqual([logEntry,],);
  });

  it("drops a roll with a wrong field type but keeps the entry", () => {
    const payload = parseBattleActionPayload({
      battle: {
        id: "battle-5",
        status: "active",
        round: 1,
        log: [{ ...logEntry, roll: { ...logEntry.roll, dc: "14", }, },],
      },
    },);

    expect(payload?.battle?.log,).toHaveLength(1,);
    expect(payload?.battle?.log[0]?.roll,).toBeUndefined();
  });
});
