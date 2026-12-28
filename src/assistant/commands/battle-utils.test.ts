// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * loadBattleEnvironment — world conditions as panel effect labels.
 * Real test DB: success reads the world's conditions snapshot, a missing
 * world degrades to empty labels (best-effort contract).
 */
import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema.js";
import { createLogger, } from "../../logger/index.js";
import type { Combatant, } from "../../rpg/combat";
import { BattleStatus, type BattleWithRoster, } from "../../rpg/service/battles";
import type { StatBlock, } from "../../rpg/stats";
import { createTestDb, } from "../../test-utils/create-test-db.js";
import { insertUsers, insertWorlds, } from "../../test-utils/insert-helpers.js";
import {
  findCombatant,
  formatRosterNames,
  loadBattleEnvironment,
  loadBattlePanelPayload,
} from "./battle-utils";

describe("findCombatant + formatRosterNames (pure)", () => {
  interface CombatantOverrides {
    id?: string;
    name?: string;
  }

  function combatant(id: string, name: string, overrides: CombatantOverrides = {},): Combatant {
    const stats: StatBlock = { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, };
    return {
      id: overrides.id ?? id,
      name: overrides.name ?? name,
      hp: 20,
      maxHp: 20,
      ac: 15,
      stats,
      level: 3,
      isNpc: false,
      initiative: 5,
      initiativeMod: 0,
      hasActed: false,
      actions: 1,
      bonusActions: 1,
      reactions: 1,
      conditions: [],
    };
  }

  it("matches a combatant by exact id, case-insensitively", () => {
    const goblin = combatant("c1", "Goblin",);
    const orc = combatant("c2", "Orc",);
    expect(findCombatant([goblin, orc,], "C2",),).toBe(orc,);
    expect(findCombatant([goblin, orc,], "c1",),).toBe(goblin,);
  });

  it("matches a combatant by name substring", () => {
    const dragon = combatant("c1", "Ancient Red Dragon",);
    expect(findCombatant([dragon,], "  red dragon  ",),).toBe(dragon,);
  });

  it("returns null for an unknown needle and for an empty roster", () => {
    const goblin = combatant("c1", "Goblin",);
    expect(findCombatant([goblin,], "beholder",),).toBeNull();
    expect(findCombatant([], "goblin",),).toBeNull();
  });

  it("prefers an id match when id and name could both match", () => {
    const goblin = combatant("orc", "Goblin",);
    const orc = combatant("c2", "Orc warlord",);
    expect(findCombatant([goblin, orc,], "orc",),).toBe(goblin,);
  });

  it("joins roster names and describes the empty-roster case", () => {
    expect(formatRosterNames([],),).toEqual({ key: "assistant.battle.rosterNone", },);
    expect(formatRosterNames([{ name: "Ada", }, { name: "Brannoc", },],),).toBe("Ada, Brannoc",);
    expect(formatRosterNames([{ name: "Ada & <Foe>", },],),).toBe("Ada & <Foe>",);
  });
});

describe("loadBattleEnvironment", () => {
  let db: Kysely<DB>;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  it("returns no labels without a world", async () => {
    expect(await loadBattleEnvironment(db, null,),).toEqual([],);
  });

  it("labels weather and season from the world snapshot", async () => {
    const userId = `user-${Date.now()}`;
    await insertUsers(
      db,
      userId,
      "Env Owner",
      { id: userId, role: "solo", status: "active", settings: "{}", } as never,
    );

    const worldId = await insertWorlds(db, userId, "Battle Env World",);

    const labels = await loadBattleEnvironment(db, worldId,);
    expect(labels,).toHaveLength(2,);
    expect(labels[0]?.name,).toMatch(/^Weather: /,);
    expect(labels[1]?.name,).toMatch(/^Season: /,);
  });

  it("degrades to no labels when the world is unreadable", async () => {
    expect(await loadBattleEnvironment(db, "world-missing",),).toEqual([],);
  });
});

describe("loadBattlePanelPayload prose", () => {
  let db: Kysely<DB>;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  function battle(overrides: Partial<BattleWithRoster> = {},): BattleWithRoster {
    return {
      id: "b1",
      chatId: "c1",
      worldId: null,
      status: BattleStatus.Completed,
      round: 2,
      turnIndex: 0,
      combatants: [],
      log: [],
      createdBy: "u1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      endedAt: null,
      ...overrides,
    };
  }

  it("attaches prose from the injected caller to the terminal summary", async () => {
    const panel = await loadBattlePanelPayload(db, battle(), {
      proseCaller: async () => "The dust settles.",
    },);

    expect(panel.summary?.prose,).toBe("The dust settles.",);
    expect(panel.summary?.lines.length,).toBeGreaterThan(0,);
  });

  it("keeps the deterministic summary when no caller is configured", async () => {
    const panel = await loadBattlePanelPayload(db, battle(),);
    expect(panel.summary,).toBeDefined();
    expect(panel.summary?.prose,).toBeUndefined();
  });

  it("skips prose for an active battle", async () => {
    let calls = 0;
    const panel = await loadBattlePanelPayload(db, battle({ status: BattleStatus.Active, },), {
      proseCaller: async () => {
        calls++;
        return "nope";
      },
    },);

    expect(panel.summary,).toBeUndefined();
    expect(calls,).toBe(0,);
  });

  it("serves persisted prose without calling the caller", async () => {
    let calls = 0;
    const panel = await loadBattlePanelPayload(db, battle({ prose: "Saved aftermath.", },), {
      proseCaller: async () => {
        calls++;
        return "fresh";
      },
    },);

    expect(panel.summary?.prose,).toBe("Saved aftermath.",);
    expect(calls,).toBe(0,);
  });
});
