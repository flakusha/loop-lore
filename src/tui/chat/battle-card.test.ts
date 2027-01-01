// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import {
  BATTLE_LOG_DESCRIPTION_CAP,
  BATTLE_LOG_ENTRY_CAP,
  battleOutcomeLabel,
  formatBattleCardRows,
  formatBattleLogRows,
  historyBattleEntry,
  parseBattleSummaryMessage,
} from "./battle-card";
import type { BattleCardEntry, BattleLogEntryPayload, BattleSummaryPayload, } from "./battle-types";

function summary(overrides: Partial<BattleSummaryPayload> = {},): BattleSummaryPayload {
  return {
    battleId: "battle-1",
    over: true,
    winner: "player",
    rounds: 3,
    survivors: ["Hero",],
    fallen: ["Ogre",],
    lines: [
      "**Combat over - the party win!**",
      "Rounds: 3 - Combatants: 2 - Survivors: 1",
      "Fallen: Ogre",
    ],
    ...overrides,
  };
}

function logEntry(overrides: Partial<BattleLogEntryPayload> = {},): BattleLogEntryPayload {
  return { type: "attack", description: "Hero hits the Ogre", critical: false, ...overrides, };
}

function entry(overrides: Partial<BattleCardEntry> = {},): BattleCardEntry {
  return {
    battleId: "battle-1",
    messageText: "summary message",
    summary: summary(),
    log: [logEntry(),],
    createdAt: 0,
    ...overrides,
  };
}

describe("parseBattleSummaryMessage", () => {
  it("splits a terminal attack message into prefix, headline, details and prose", () => {
    const content = [
      "The Ogre roars.",
      "",
      "Hero (HP 10/10) - Ogre (HP 3/20)",
      "",
      "**Combat over - the party win!**",
      "Rounds: 3 - Combatants: 2 - Survivors: 1",
      "Fallen: Ogre",
      "",
      "The dust settles.",
    ].join("\n",);

    expect(parseBattleSummaryMessage(content,),).toEqual({
      prefix: "The Ogre roars.\n\nHero (HP 10/10) - Ogre (HP 3/20)",
      headline: "**Combat over - the party win!**",
      details: ["Rounds: 3 - Combatants: 2 - Survivors: 1", "Fallen: Ogre",],
      trailing: "The dust settles.",
    },);
  });

  it("recognizes the enemies headline and the abandoned headline", () => {
    expect(parseBattleSummaryMessage("**Combat over - the enemies win!**",)?.headline,)
      .toBe("**Combat over - the enemies win!**",);

    expect(parseBattleSummaryMessage("**Battle ended.**",)?.headline,).toBe("**Battle ended.**",);
  });

  it("returns null when no headline is present", () => {
    expect(parseBattleSummaryMessage("just a normal message",),).toBeNull();
    expect(parseBattleSummaryMessage("",),).toBeNull();
  });

  it("ignores a headline embedded in other text", () => {
    expect(parseBattleSummaryMessage("it said **Combat over - the party win!** loudly",),).toBeNull();
  });

  it("tolerates a headline-only summary", () => {
    expect(parseBattleSummaryMessage("**Battle ended.**",),).toEqual({
      prefix: "",
      headline: "**Battle ended.**",
      details: [],
      trailing: "",
    },);
  });

  it("never throws on braces, control bytes or surrogate pairs", () => {
    const content = "\u0007{red-fg}🧙\u001b[31m\n**Battle ended.**\nFallen: \u0000Örg";
    const parsed = parseBattleSummaryMessage(content,);
    expect(parsed?.prefix,).toContain("🧙",);
    expect(parsed?.details,).toEqual(["Fallen: \u0000Örg",],);
  });
});

describe("battleOutcomeLabel", () => {
  it("names the winner, the loser and an abandoned battle", () => {
    expect(battleOutcomeLabel(summary(),),).toBe("Victory",);
    expect(battleOutcomeLabel(summary({ winner: "enemy", },),),).toBe("Defeat",);
    expect(battleOutcomeLabel(summary({ winner: null, },),),).toBe("Battle over",);
    expect(battleOutcomeLabel(summary({ over: false, },),),).toBe("Battle in progress",);
  });
});

describe("formatBattleCardRows", () => {
  it("renders one grouped card with outcome, stripped lines, prose and log hint", () => {
    const rows = formatBattleCardRows(entry({ summary: summary({ prose: "A hard-won fight.", },), },),);
    expect(rows[0],).toContain("Victory",);
    expect(rows[0],).toContain("3 rounds",);
    expect(rows.some((row,) => row.includes("**",)),).toBe(false,);
    expect(rows,).toContain("  Combat over - the party win!",);
    expect(rows,).toContain("  A hard-won fight.",);
    expect(rows.at(-1,),).toContain("[b] battle log (1)",);
  });

  it("omits the log hint when no log is attached", () => {
    const rows = formatBattleCardRows(entry({ log: [], },),);
    expect(rows.some((row,) => row.includes("[b]",)),).toBe(false,);
  });

  it("falls back to a deterministic headline when the summary lines are empty", () => {
    const rows = formatBattleCardRows(entry({ summary: summary({ lines: [], winner: null, },), },),);
    expect(rows,).toContain("  Battle ended.",);
  });

  it("escapes server text and leaves prose markdown untouched", () => {
    const rows = formatBattleCardRows(entry({
      summary: summary({
        lines: ["**Battle ended.** {evil}",],
        prose: "keeps **emphasis** and \u0007 control",
      },),
    },),);

    const text = rows.join("\n",);
    expect(text,).toContain("{open}evil{close}",);
    expect(text,).not.toContain("\u0007",);
    expect(text,).toContain("keeps **emphasis**",);
  });

  it("uses the singular round label", () => {
    expect(formatBattleCardRows(entry({ summary: summary({ rounds: 1, },), },),)[0],).toContain(" · 1 round",);
  });
});

describe("formatBattleLogRows", () => {
  it("renders damage, roll and critical markers", () => {
    const rows = formatBattleLogRows([
      logEntry({
        damage: 7,
        critical: true,
        roll: { natural: 20, modifier: 4, total: 24, dc: 14, hit: true, criticalMiss: false, },
      },),
      logEntry({
        description: "miss",
        roll: { natural: 2, modifier: 1, total: 3, dc: 14, hit: false, criticalMiss: false, },
      },),
    ],);

    expect(rows[0],).toContain("[7 dmg]",);
    expect(rows[0],).toContain("[d20 20 → 24 vs DC 14]",);
    expect(rows[0],).toContain("[crit]",);
    expect(rows[1],).toContain("(miss)",);
  });

  it("caps a long description with an ellipsis", () => {
    const rows = formatBattleLogRows([logEntry({ description: "x".repeat(BATTLE_LOG_DESCRIPTION_CAP + 50,), },),],);
    expect(rows[0],).toContain("…",);
    expect(rows[0]!.length,).toBeLessThan(BATTLE_LOG_DESCRIPTION_CAP + 60,);
  });

  it("keeps the newest entries and reports how many were omitted", () => {
    const log = Array.from(
      { length: BATTLE_LOG_ENTRY_CAP + 3, },
      (_, i,) => logEntry({ description: `entry ${i}`, },),
    );

    const rows = formatBattleLogRows(log,);
    expect(rows,).toHaveLength(BATTLE_LOG_ENTRY_CAP + 1,);
    expect(rows[0],).toContain("3 earlier entries not shown",);
    expect(rows.at(-1,),).toContain(`entry ${BATTLE_LOG_ENTRY_CAP + 2}`,);
  });

  it("escapes the entry type and description", () => {
    const rows = formatBattleLogRows([logEntry({ type: "{bold}", description: "\u001b[31mred{/red-fg}", },),],);
    expect(rows[0],).toContain("{open}bold{close}",);
    expect(rows[0],).not.toContain("\u001b",);
  });
});

describe("historyBattleEntry", () => {
  it("rebuilds a card from persisted text and keeps the pointer id", () => {
    const content = [
      "The Ogre falls.",
      "**Combat over - the enemies win!**",
      "Rounds: 4 - Combatants: 2 - Survivors: 0",
      "The party is defeated.",
    ].join("\n",);

    const history = historyBattleEntry(content, "battle-9",);
    expect(history?.battleId,).toBe("battle-9",);
    expect(history?.fromHistory,).toBe(true,);
    expect(history?.log,).toEqual([],);
    expect(history?.summary.winner,).toBe("enemy",);
    expect(history?.summary.rounds,).toBe(4,);
    expect(history?.summary.lines,).toEqual([
      "**Combat over - the enemies win!**",
      "Rounds: 4 - Combatants: 2 - Survivors: 0",
    ],);

    expect(history?.summary.prose,).toBe("The party is defeated.",);
  });

  it("reads the abandoned headline with no rounds", () => {
    const history = historyBattleEntry("**Battle ended.**", "battle-9",);
    expect(history?.summary.winner,).toBeNull();
    expect(history?.summary.rounds,).toBe(0,);
  });

  it("returns null when the text is not a terminal summary", () => {
    expect(historyBattleEntry("**Battle started!**", "battle-9",),).toBeNull();
  });

  it("renders the [b] hint without a log and omits empty rounds", () => {
    const history = historyBattleEntry("**Battle ended.**", "battle-9",)!;
    const rows = formatBattleCardRows(history,);
    expect(rows[0],).not.toContain("round",);
    expect(rows.at(-1,),).toContain("[b] battle log",);
    expect(rows.at(-1,),).not.toContain("(",);
  });
});
