// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Battle item + social action tests over a real test DB, plus the pure
 * helpers (`onUseHealAmount`, `usableBattleItems`, `findUsableItem`,
 * `parseSocialAction`, `splitItemArgs`, `actingCombatant`, `formatBattle`,
 * `serializeBattle`) they are built from.
 */
import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import { type Kysely, type KyselyPlugin, type RootOperationNode, TableNode, } from "kysely";
import { splitItemArgs, } from "../../assistant/commands/battle-actions.js";
import {
  actingCombatant,
  formatBattle,
  serializeBattle,
} from "../../assistant/commands/battle-utils.js";
import { renderMessage, } from "../../assistant/commands/i18n/system-message.js";
import type { DB, } from "../../db/schema.js";
import { createLogger, } from "../../logger/index.js";
import { createI18nContext, } from "../../middleware/i18n.js";
import type { Combatant, } from "../../rpg/combat.js";
import type { StatBlock, } from "../../rpg/stats.js";
import { createTestDb, } from "../../test-utils/create-test-db.js";
import {
  insertActorItems,
  insertActors,
  insertItems,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers.js";
import { uid, } from "../../utils.js";
import {
  findUsableItem,
  getBattle,
  listUsableBattleItems,
  onUseHealAmount,
  performSocialAction,
  startBattle,
  usableBattleItems,
  useBattleItem,
} from "./battles.js";
import { persistBattle, } from "./battles/persistence.js";
import {
  BATTLE_SOCIAL_ACTIONS,
  BattleStatus,
  buildCombatant,
  parseSocialAction,
} from "./battles/types.js";

const stats: StatBlock = { str: 16, dex: 14, con: 12, int: 10, wis: 8, cha: 6, };

/** Metadata JSON encoding an on-use heal effect. */
const healMeta = (amount: number,): string =>
  JSON.stringify({ effects: [{ kind: "on_use", action: "heal", payload: { amount, }, },], },);

/** True when `node` is a SELECT whose FROM includes `actor_items`. */
function selectsActorItems(node: RootOperationNode,): boolean {
  if (node.kind !== "SelectQueryNode") { return false; }
  return node.from?.froms.some((from,) => TableNode.is(from,) && JSON.stringify(from,).includes("actor_items",)) ??
    false;
}

/**
 * Fire `sideEffect` right after the first `actor_items` SELECT completes — the
 * deterministic stand-in for a concurrent consumer that commits between the
 * battle action's inventory listing and its own write. The write goes through
 * the raw handle: a nested Kysely query would re-enter the driver.
 */
function interleaveAfterActorItemsRead(sideEffect: () => void,): KyselyPlugin {
  let armed = false;
  let fired = false;
  return {
    transformQuery: (args,) => {
      if (!fired && selectsActorItems(args.node,)) { armed = true; }
      return args.node;
    },
    transformResult: (args,) => {
      if (armed && !fired) {
        fired = true;
        sideEffect();
      }

      return Promise.resolve(args.result,);
    },
  };
}

/**
 * Fire `sideEffect` right after the Nth `actor_items` SELECT completes — the
 * deterministic stand-in for a writer that commits between the in-transaction
 * re-read and the conditional write it guards. The write goes through the raw
 * handle: a nested Kysely query would re-enter the driver.
 */
function interleaveAfterNthActorItemsRead(nth: number, sideEffect: () => void,): KyselyPlugin {
  let seen = 0;
  let armed = false;
  let fired = false;
  return {
    transformQuery: (args,) => {
      if (!fired && selectsActorItems(args.node,)) {
        seen += 1;
        if (seen === nth) { armed = true; }
      }

      return args.node;
    },
    transformResult: (args,) => {
      if (armed && !fired) {
        fired = true;
        sideEffect();
      }

      return Promise.resolve(args.result,);
    },
  };
}

/**
 * @param id
 * @param name
 * @param isNpc
 * @param hp
 */
function makeCombatant(id: string, name: string, isNpc: boolean, hp = 30,): Combatant {
  return buildCombatant(id, name, stats, 5, hp, 16, isNpc,);
}

/** Seed world + actor so `actor_items` FKs resolve. */
async function seedActor(
  database: Kysely<DB>,
  owner: string,
  actorId: string,
): Promise<void> {
  const worldId = uid();
  await insertWorlds(database, owner, "Battle World", { id: worldId, } as never,);
  await insertActors(database, "Fighter", { id: actorId, user_id: owner, } as never,);
  await insertItems(database, worldId, "Healing Draught", "consumable", {} as never,);
  await insertItems(database, worldId, "Rusty Sword", "weapon", {} as never,);
}

describe("battle item helpers (pure)", () => {
  it("onUseHealAmount reads both metadata encodings and rejects junk", () => {
    expect(onUseHealAmount(healMeta(7,),),).toBe(7,);
    expect(onUseHealAmount(JSON.stringify([{ kind: "on_use", action: "heal", payload: { amount: 3, }, },],),),).toBe(
      3,
    );

    expect(onUseHealAmount(JSON.stringify({ kind: "on_use", action: "heal", payload: { amount: 3, }, },),),).toBeNull();
    expect(onUseHealAmount(JSON.stringify({ effects: [{ kind: "passive", },], },),),).toBeNull();
    expect(onUseHealAmount("not json",),).toBeNull();
    expect(onUseHealAmount(null,),).toBeNull();
    expect(
      onUseHealAmount(JSON.stringify({ effects: [{ kind: "on_use", action: "heal", payload: { amount: -1, }, },], },),),
    ).toBeNull();
  });

  it("usableBattleItems keeps stocked heal consumables, name-sorted", () => {
    const rows = [
      { id: "1", name: "Zed Potion", quantity: 2, item_type: "consumable", metadata: healMeta(5,), },
      { id: "2", name: "Empty Flask", quantity: 0, item_type: "consumable", metadata: healMeta(5,), },
      { id: "3", name: "Sword", quantity: 1, item_type: "weapon", metadata: healMeta(5,), },
      { id: "4", name: "Plain Bread", quantity: 3, item_type: "consumable", metadata: null, },
      { id: "5", name: "Aloe Salve", quantity: 1, item_type: "consumable", metadata: healMeta(2,), },
    ] as Parameters<typeof usableBattleItems>[0];

    expect(usableBattleItems(rows,).map((i,) => i.name),).toEqual(["Aloe Salve", "Zed Potion",],);
  });

  it("findUsableItem matches id, exact name, then loose name", () => {
    const items = [
      { id: "row-1", name: "Healing Draught", quantity: 1, },
      { id: "row-2", name: "Antidote", quantity: 1, },
    ];

    expect(findUsableItem(items, "row-2",)?.name,).toBe("Antidote",);
    expect(findUsableItem(items, "healing draught",)?.id,).toBe("row-1",);
    expect(findUsableItem(items, "dote",)?.name,).toBe("Antidote",);
    expect(findUsableItem(items, "  ",),).toBeNull();
    expect(findUsableItem(items, "nope",),).toBeNull();
  });

  it("parseSocialAction accepts canonical verbs (case-insensitive) only", () => {
    for (const verb of BATTLE_SOCIAL_ACTIONS) {
      expect(parseSocialAction(verb.toUpperCase(),),).toBe(verb,);
    }

    expect(parseSocialAction("  flee ",),).toBeNull();
    expect(parseSocialAction(undefined,),).toBeNull();
  });

  it("splitItemArgs greedily binds leading args to item names", () => {
    const items = [{ id: "i1", name: "Healing Draught", quantity: 1, },];
    expect(splitItemArgs(items, ["healing", "draught", "orc",],),).toEqual({
      item: items[0]!,
      targetArgs: ["draught", "orc",],
    },);

    expect(splitItemArgs(items, ["i1",],),).toEqual({ item: items[0]!, targetArgs: [], },);
    expect(splitItemArgs(items, ["mystery",],),).toBeNull();
    expect(splitItemArgs(items, [],),).toBeNull();
  });

  it("actingCombatant prefers player-side roster entries", () => {
    const battle = {
      combatants: [makeCombatant("orc", "Orc", true,), makeCombatant("alice", "Alice", false,),],
      turnIndex: 0,
    } as Parameters<typeof actingCombatant>[0];

    expect(actingCombatant(battle,)?.id,).toBe("alice",);
    expect(actingCombatant({ ...battle, combatants: [], },),).toBeNull();
    expect(actingCombatant({ ...battle, combatants: [makeCombatant("solo", "Solo", true,),], },)?.id,)
      .toBe("solo",);
  });

  it("formatBattle renders round, roster HP/AC, and the acting turn", () => {
    const battle = {
      status: "active",
      round: 2,
      turnIndex: 1,
      combatants: [makeCombatant("alice", "Alice", false,), makeCombatant("orc", "Orc", true, 0,),],
    } as Parameters<typeof formatBattle>[0];

    const text = renderMessage(formatBattle(battle,), createI18nContext("en",).t,);
    expect(text,).toContain("Round 2",);
    expect(text,).toContain("HP 30/30",);
    expect(text,).toContain("💀",);
    expect(text,).toContain("Orc's turn.",);
  });

  it("serializeBattle maps the roster and carries usable items", () => {
    const battle = {
      id: "b1",
      status: "active",
      round: 1,
      turnIndex: 0,
      combatants: [makeCombatant("alice", "Alice", false, 12,),],
      log: [],
    } as unknown as Parameters<typeof serializeBattle>[0];

    const view = serializeBattle(battle, [{ id: "i1", name: "Draught", quantity: 2, },],);
    expect(view,).toMatchObject({ id: "b1", round: 1, turnIndex: 0, status: "active", },);
    expect(view.items,).toHaveLength(1,);
    expect(view.combatants[0],).toEqual({
      id: "alice",
      name: "Alice",
      hp: 12,
      maxHp: 12,
      initiative: view.combatants[0]!.initiative,
      conditions: [],
      actions: view.combatants[0]!.actions,
      bonusActions: view.combatants[0]!.bonusActions,
      reactions: view.combatants[0]!.reactions,
      ac: view.combatants[0]!.ac,
      attackBonus: view.combatants[0]!.attackBonus,
    },);

    expect(view.log,).toEqual([],);
    expect(view.environmentalEffects,).toEqual([],);
  });

  it("serializeBattle delivers action economy and environmental effects", () => {
    const alice = makeCombatant("alice", "Alice", false, 12,);
    const battle = {
      id: "b3",
      status: "active",
      round: 1,
      turnIndex: 0,
      combatants: [alice,],
      log: [],
    } as unknown as Parameters<typeof serializeBattle>[0];

    const view = serializeBattle(battle, [], [{ name: "Weather: rain", },],);
    expect(view.combatants[0],).toMatchObject({ actions: 1, bonusActions: 1, reactions: 1, },);
    expect(view.environmentalEffects,).toEqual([{ name: "Weather: rain", },],);
  });

  it("serializeBattle delivers combatant conditions and the battle log", () => {
    const alice = makeCombatant("alice", "Alice", false, 12,);
    alice.conditions = ["stunned", "poisoned",];
    const battle = {
      id: "b2",
      status: "active",
      round: 2,
      turnIndex: 1,
      combatants: [alice,],
      log: [
        {
          actorId: "alice",
          type: "attack",
          targetId: "orc",
          attack: {
            roll: { dice: [20,], modifier: 3, total: 23, },
            total: 23,
            hit: true,
            criticalHit: true,
            criticalMiss: false,
            damage: {
              baseDice: { dice: [6,], modifier: 2, total: 8, },
              abilityMod: 2,
              flatBonus: 0,
              totalBeforeResist: 8,
              finalDamage: 8,
              damageType: "physical",
              isCritical: true,
            },
            narration: "Alice crushes the orc for 8 damage.",
          },
          damage: 8,
          description: "Alice crushes the orc for 8 damage.",
        },
        {
          actorId: "alice",
          type: "bonus_action",
          targetId: "alice",
          damage: 3,
          description: "Alice recovers 3 HP.",
        },
        {
          actorId: "alice",
          type: "bonus_action",
          targetId: "orc",
          description: "Alice (negotiate → Orc): the orc hesitates.",
        },
      ],
    } as Parameters<typeof serializeBattle>[0];

    const view = serializeBattle(battle,);
    expect(view.combatants[0]?.conditions,).toEqual(["stunned", "poisoned",],);

    // Lean payload: narration + indicator fields only, never the raw attack roll.
    expect(view.log,).toEqual([
      { type: "attack", damage: 8, critical: true, description: "Alice crushes the orc for 8 damage.", },
      { type: "bonus_action", damage: 3, critical: false, description: "Alice recovers 3 HP.", },
      { type: "bonus_action", critical: false, description: "Alice (negotiate → Orc): the orc hesitates.", },
    ],);
  });

  it("serializeBattle projects the attack roll into a lean roll summary", () => {
    const alice = makeCombatant("alice", "Alice", false, 12,);
    const orc = makeCombatant("orc", "Orc", true, 15,);
    const battle = {
      id: "b3",
      status: "active",
      round: 1,
      turnIndex: 0,
      combatants: [alice, orc,],
      log: [
        {
          actorId: "alice",
          type: "attack",
          targetId: "orc",
          attack: {
            roll: {
              dice: [{ sides: 20, value: 20, exploded: false, },],
              rawTotal: 20,
              modifier: 3,
              total: 23,
              advantageMode: "normal",
              natural20: true,
              natural1: false,
            },
            total: 23,
            hit: true,
            criticalHit: true,
            criticalMiss: false,
            damage: null,
            narration: "Alice crushes the orc.",
          },
          damage: 8,
          description: "Alice crushes the orc for 8 damage.",
        },
      ],
    } as unknown as Parameters<typeof serializeBattle>[0];

    const view = serializeBattle(battle,);
    // The panel gets the roll math it needs — never the raw dice.
    expect(view.log[0]?.roll,).toEqual({
      natural: 20,
      modifier: 3,
      total: 23,
      dc: 16,
      hit: true,
      criticalMiss: false,
    },);

    expect(JSON.stringify(view.log[0]?.roll,),).not.toContain("dice",);
  });

  it("serializeBattle carries the backend hit verdict, not a client-side guess", () => {
    const alice = makeCombatant("alice", "Alice", false, 12,);
    const orc = makeCombatant("orc", "Orc", true, 15,);
    // A natural 20 hits whatever the DC is; a natural 1 misses whatever the
    // total is. Only the backend's own verdict can express that.
    const crit = {
      actorId: "alice",
      type: "attack",
      targetId: "orc",
      attack: {
        roll: {
          dice: [{ sides: 20, value: 20, exploded: false, },],
          rawTotal: 20,
          modifier: 3,
          total: 23,
          advantageMode: "normal",
          natural20: true,
          natural1: false,
        },
        total: 23,
        hit: true,
        criticalHit: true,
        criticalMiss: false,
        damage: null,
        narration: "Alice crushes the orc.",
      },
      damage: 8,
      description: "Alice crushes the orc for 8 damage.",
    };

    const battle = {
      id: "b5",
      status: "active",
      round: 1,
      turnIndex: 0,
      combatants: [alice, orc,],
      log: [crit,],
    } as unknown as Parameters<typeof serializeBattle>[0];

    expect(serializeBattle(battle,).log[0]?.roll?.hit,).toBe(true,);

    // Same roll maths, but the backend resolved it as a natural-1 miss.
    const missed = {
      ...crit,
      attack: {
        ...crit.attack,
        roll: {
          ...crit.attack.roll,
          dice: [{ sides: 20, value: 1, exploded: false, },],
          rawTotal: 1,
          total: 4,
          natural20: false,
          natural1: true,
        },
        total: 4,
        hit: false,
        criticalHit: false,
        criticalMiss: true,
      },
    };

    const missView = serializeBattle(
      { ...battle, log: [missed,], } as unknown as Parameters<typeof serializeBattle>[0],
    );

    expect(missView.log[0]?.roll,).toEqual({
      natural: 1,
      modifier: 3,
      total: 4,
      dc: 16,
      hit: false,
      criticalMiss: true,
    },);
  });

  it("serializeBattle projects a social negotiate roll into a lean roll summary", () => {
    const alice = makeCombatant("alice", "Alice", false, 12,);
    const orc = makeCombatant("orc", "Orc", true, 15,);
    const battle = {
      id: "b6",
      status: "active",
      round: 1,
      turnIndex: 0,
      combatants: [alice, orc,],
      log: [
        {
          actorId: "alice",
          type: "free_action",
          targetId: "orc",
          skillCheck: {
            natural: 17,
            modifier: 2,
            total: 19,
            dc: 15,
            success: true,
            criticalSuccess: false,
            criticalFailure: false,
          },
          description: "Alice (negotiate → Orc): Success! Roll: 19 vs DC 15",
        },
        {
          actorId: "alice",
          type: "free_action",
          targetId: "orc",
          description: "Alice (taunt → Orc): Taunt failed! Target remains composed.",
        },
      ],
    } as unknown as Parameters<typeof serializeBattle>[0];

    const view = serializeBattle(battle,);
    // Negotiate carries its own DC — no roster lookup, backend verdict intact.
    expect(view.log[0]?.roll,).toEqual({
      natural: 17,
      modifier: 2,
      total: 19,
      dc: 15,
      hit: true,
      criticalMiss: false,
    },);

    expect(view.log[0]?.critical,).toBe(false,);
    // Deterministic verbs persist narration only — never a chip.
    expect(view.log[1]?.roll,).toBeUndefined();
  });

  it("serializeBattle omits the roll summary when the persisted roll is unreadable", () => {
    const alice = makeCombatant("alice", "Alice", false, 12,);
    const orc = makeCombatant("orc", "Orc", true, 15,);
    const battle = {
      id: "b4",
      status: "active",
      round: 1,
      turnIndex: 0,
      combatants: [alice, orc,],
      log: [
        {
          actorId: "alice",
          type: "attack",
          targetId: "orc",
          attack: {
            roll: { dice: [20,], modifier: 3, total: 23, },
            total: 23,
            hit: true,
            criticalHit: true,
            criticalMiss: false,
            damage: null,
            narration: "Alice crushes the orc.",
          },
          damage: 8,
          description: "Alice crushes the orc for 8 damage.",
        },
      ],
    } as unknown as Parameters<typeof serializeBattle>[0];

    const view = serializeBattle(battle,);
    // An unreadable roll drops the summary, not the narration line.
    expect(view.log[0]?.roll,).toBeUndefined();
    expect(view.log[0]?.description,).toBe("Alice crushes the orc for 8 damage.",);
  });
});

describe("battle item + social service", () => {
  let db: Kysely<DB>;
  let sqlite: import("bun:sqlite").Database;
  let createdBy: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, sqlite, } = await createTestDb());
    createdBy = uid();
    await insertUsers(
      db,
      `user-${createdBy}`,
      "Item User",
      { id: createdBy, role: "solo", status: "active", settings: "{}", } as never,
    );
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  it("listUsableBattleItems returns the actor's stocked heal consumables", async () => {
    const actorId = uid();
    await seedActor(db, createdBy, actorId,);
    await insertActorItems(db, actorId, "Healing Draught", "consumable" as never, {
      id: "dr-1",
      quantity: 3,
      metadata: healMeta(8,),
    },);

    await insertActorItems(db, actorId, "Rusty Sword", "weapon" as never, { id: "sw-1", quantity: 1, },);

    const items = await listUsableBattleItems({ database: db, }, actorId,);
    expect(items,).toEqual([{ id: "dr-1", name: "Healing Draught", quantity: 3, },],);
  });

  it("useBattleItem heals the target, logs the action, and consumes one unit", async () => {
    const actorId = uid();
    await seedActor(db, createdBy, actorId,);
    await insertActorItems(db, actorId, "Healing Draught", "consumable" as never, {
      id: "dr-2",
      quantity: 2,
      metadata: healMeta(6,),
    },);

    const battle = await startBattle({ database: db, }, {
      chatId: uid(),
      createdBy,
      combatants: [makeCombatant(actorId, "Alice", false, 20,), makeCombatant("orc", "Orc", true, 15,),],
    },);

    // Damage the target so the heal has room to land.
    const orc = battle.combatants.find((c,) => c.id === "orc")!;
    orc.hp = 10;
    await persistBattle(
      { database: db, },
      battle.id,
      battle.round,
      battle.turnIndex,
      battle.combatants,
      battle.log,
      BattleStatus.Active,
      battle.updatedAt,
    );

    const result = await useBattleItem({ database: db, }, {
      battleId: battle.id,
      actorId,
      targetId: "orc",
      itemId: "Healing Draught",
    },);

    // healCombatant scales the raw amount; assert the invariant, not the magic number.
    expect(result.healed,).toBe(result.target.hp - 10,);
    expect(result.healed,).toBeGreaterThan(0,);
    expect(result.item.quantity,).toBe(1,);
    expect(result.combatants.find((c,) => c.id === "orc")?.hp,).toBe(result.target.hp,);

    // The actor spent its item action; the log persisted the UseItem entry.
    const reloaded = await getBattle({ database: db, }, battle.id,);
    expect(reloaded!.log.at(-1,)?.type,).toBe("use_item",);

    // Stock decremented in the inventory.
    const remaining = await listUsableBattleItems({ database: db, }, actorId,);
    expect(remaining[0]?.quantity,).toBe(1,);
  });

  it("useBattleItem does not consume inventory when the battle persist fails (BUG-usebattleitem-consumes-inventory-and-persists-battle-outside)", async () => {
    const actorId = uid();
    await seedActor(db, createdBy, actorId,);
    await insertActorItems(db, actorId, "Healing Draught", "consumable" as never, {
      id: "dr-tx-rollback",
      quantity: 2,
      metadata: healMeta(6,),
    },);

    const battle = await startBattle({ database: db, }, {
      chatId: uid(),
      createdBy,
      combatants: [makeCombatant(actorId, "Alice", false, 20,), makeCombatant("orc-tx", "Orc", true, 15,),],
    },);

    const orc = battle.combatants.find((c,) => c.id === "orc-tx")!;
    orc.hp = 10;
    await persistBattle(
      { database: db, },
      battle.id,
      battle.round,
      battle.turnIndex,
      battle.combatants,
      battle.log,
      BattleStatus.Active,
      battle.updatedAt,
    );

    // Fail the SECOND write (persistBattle) after the inventory consumption.
    sqlite.exec(
      `CREATE TRIGGER fail_battle_persist_tx BEFORE UPDATE ON battles
       WHEN OLD.id = '${battle.id}' BEGIN SELECT RAISE(ABORT, 'simulated persist failure'); END;`,
    );

    try {
      await expect(useBattleItem({ database: db, }, {
        battleId: battle.id,
        actorId,
        targetId: "orc-tx",
        itemId: "Healing Draught",
      },),).rejects.toThrow();

      // The consumption must roll back with the failed persist.
      const remaining = await listUsableBattleItems({ database: db, }, actorId,);
      expect(remaining[0]?.quantity,).toBe(2,);
    } finally {
      sqlite.exec("DROP TRIGGER fail_battle_persist_tx;",);
    }
  });

  it("useBattleItem loses the write from a stale snapshot and keeps the stock", async () => {
    const actorId = uid();
    await seedActor(db, createdBy, actorId,);
    const itemId = "dr-stale";
    await insertActorItems(db, actorId, "Healing Draught", "consumable" as never, {
      id: itemId,
      quantity: 2,
      metadata: healMeta(6,),
    },);

    const battle = await startBattle({ database: db, }, {
      chatId: uid(),
      createdBy,
      combatants: [makeCombatant(actorId, "Alice", false, 20,), makeCombatant("orc-stale", "Orc", true, 15,),],
    },);

    const orc = battle.combatants.find((c,) => c.id === "orc-stale")!;
    orc.hp = 10;
    await persistBattle(
      { database: db, },
      battle.id,
      battle.round,
      battle.turnIndex,
      battle.combatants,
      battle.log,
      BattleStatus.Active,
      battle.updatedAt,
    );

    // A concurrent battle action lands AFTER this caller read its snapshot
    // (fired on the actor_items read, which follows the battle read) but
    // before its transactional write. The snapshot-conditional battle update
    // must refuse, and the inventory unit consumed in the same transaction
    // rolls back with it.
    const raced = db.withPlugin(interleaveAfterActorItemsRead(
      () => {
        sqlite.run(
          "UPDATE battles SET round = round + 1, updated_at = datetime('now') WHERE id = ?",
          [battle.id,],
        );
      },
    ),);

    await expect(useBattleItem({ database: raced, }, {
      battleId: battle.id,
      actorId,
      targetId: "orc-stale",
      itemId: "Healing Draught",
    },),).rejects.toThrow("no longer active (concurrent modification)",);

    // The loser's inventory unit was NOT consumed.
    const remaining = await listUsableBattleItems({ database: db, }, actorId,);
    expect(remaining[0]?.quantity,).toBe(2,);
  });

  it("useBattleItem consumes the stock it finds inside the transaction (BUG-consumeinventoryunit-uses-stale-quantity-toctou)", async () => {
    const actorId = uid();
    await seedActor(db, createdBy, actorId,);
    const itemId = "dr-race";
    await insertActorItems(db, actorId, "Healing Draught", "consumable" as never, {
      id: itemId,
      quantity: 2,
      metadata: healMeta(6,),
    },);

    const battle = await startBattle({ database: db, }, {
      chatId: uid(),
      createdBy,
      combatants: [makeCombatant(actorId, "Alice", false, 20,), makeCombatant("orc-race", "Orc", true, 15,),],
    },);

    const orc = battle.combatants.find((c,) => c.id === "orc-race")!;
    orc.hp = 10;
    await persistBattle(
      { database: db, },
      battle.id,
      battle.round,
      battle.turnIndex,
      battle.combatants,
      battle.log,
      BattleStatus.Active,
      battle.updatedAt,
    );

    // A concurrent consumer takes one unit after the battle action listed the
    // inventory but before its transaction reads the stock. The consumption must
    // use the quantity observed inside the transaction, not the stale one.
    const raced = db.withPlugin(interleaveAfterActorItemsRead(
      () => {
        sqlite.run("UPDATE actor_items SET quantity = 1 WHERE id = ?", [itemId,],);
      },
    ),);

    const result = await useBattleItem({ database: raced, }, {
      battleId: battle.id,
      actorId,
      targetId: "orc-race",
      itemId: "Healing Draught",
    },);

    // The last unit was consumed, so the stack row is gone.
    expect(result.item.quantity,).toBe(0,);
    const row = await db
      .selectFrom("actor_items",)
      .select(["quantity",],)
      .where("id", "=", itemId,)
      .executeTakeFirst();

    expect(row,).toBeUndefined();
  });

  it("useBattleItem reports a vanished stack instead of a concurrent-modification error", async () => {
    const actorId = uid();
    await seedActor(db, createdBy, actorId,);
    const itemId = "dr-gone";
    await insertActorItems(db, actorId, "Healing Draught", "consumable" as never, {
      id: itemId,
      quantity: 2,
      metadata: healMeta(6,),
    },);

    const battle = await startBattle({ database: db, }, {
      chatId: uid(),
      createdBy,
      combatants: [makeCombatant(actorId, "Alice", false, 20,), makeCombatant("orc-gone", "Orc", true, 15,),],
    },);

    const orc = battle.combatants.find((c,) => c.id === "orc-gone")!;
    orc.hp = 10;
    await persistBattle(
      { database: db, },
      battle.id,
      battle.round,
      battle.turnIndex,
      battle.combatants,
      battle.log,
      BattleStatus.Active,
      battle.updatedAt,
    );

    const raced = db.withPlugin(interleaveAfterActorItemsRead(
      () => {
        sqlite.run("DELETE FROM actor_items WHERE id = ?", [itemId,],);
      },
    ),);

    await expect(useBattleItem({ database: raced, }, {
      battleId: battle.id,
      actorId,
      targetId: "orc-gone",
      itemId: "Healing Draught",
    },),).rejects.toThrow(`Item ${itemId} is no longer in inventory`,);
  });

  it("useBattleItem reports a concurrent modification when the stack changes inside the transaction", async () => {
    const actorId = uid();
    await seedActor(db, createdBy, actorId,);
    const itemId = "dr-guard";
    await insertActorItems(db, actorId, "Healing Draught", "consumable" as never, {
      id: itemId,
      quantity: 2,
      metadata: healMeta(6,),
    },);

    const battle = await startBattle({ database: db, }, {
      chatId: uid(),
      createdBy,
      combatants: [makeCombatant(actorId, "Alice", false, 20,), makeCombatant("orc-guard", "Orc", true, 15,),],
    },);

    const orc = battle.combatants.find((c,) => c.id === "orc-guard")!;
    orc.hp = 10;
    await persistBattle(
      { database: db, },
      battle.id,
      battle.round,
      battle.turnIndex,
      battle.combatants,
      battle.log,
      BattleStatus.Active,
      battle.updatedAt,
    );

    // The second `actor_items` SELECT is the re-read INSIDE the transaction. A
    // writer landing right after it must trip the conditional-write guard
    // instead of silently overwriting the stock
    // (BUG-consumeinventoryunit-uses-stale-quantity-toctou).
    const raced = db.withPlugin(interleaveAfterNthActorItemsRead(2, () => {
      sqlite.run("UPDATE actor_items SET quantity = 5 WHERE id = ?", [itemId,],);
    },),);

    await expect(useBattleItem({ database: raced, }, {
      battleId: battle.id,
      actorId,
      targetId: "orc-guard",
      itemId: "Healing Draught",
    },),).rejects.toThrow(`Item ${itemId} was modified concurrently`,);

    // The failed consumption rolled back: the stack still holds its units.
    const row = await db
      .selectFrom("actor_items",)
      .select(["quantity",],)
      .where("id", "=", itemId,)
      .executeTakeFirst();

    expect(row?.quantity,).toBe(2,);
  });

  it("useBattleItem reports a concurrent modification when the last unit changes inside the transaction", async () => {
    const actorId = uid();
    await seedActor(db, createdBy, actorId,);
    const itemId = "dr-guard-last";
    await insertActorItems(db, actorId, "Healing Draught", "consumable" as never, {
      id: itemId,
      quantity: 1,
      metadata: healMeta(6,),
    },);

    const battle = await startBattle({ database: db, }, {
      chatId: uid(),
      createdBy,
      combatants: [
        makeCombatant(actorId, "Alice", false, 20,),
        makeCombatant("orc-guard-last", "Orc", true, 15,),
      ],
    },);

    const orc = battle.combatants.find((c,) => c.id === "orc-guard-last")!;
    orc.hp = 10;
    await persistBattle(
      { database: db, },
      battle.id,
      battle.round,
      battle.turnIndex,
      battle.combatants,
      battle.log,
      BattleStatus.Active,
      battle.updatedAt,
    );

    // Same race on the DELETE path (the stack holds the last unit): the
    // conditional delete must refuse to remove a row that still holds stock.
    const raced = db.withPlugin(interleaveAfterNthActorItemsRead(2, () => {
      sqlite.run("UPDATE actor_items SET quantity = 5 WHERE id = ?", [itemId,],);
    },),);

    await expect(useBattleItem({ database: raced, }, {
      battleId: battle.id,
      actorId,
      targetId: "orc-guard-last",
      itemId: "Healing Draught",
    },),).rejects.toThrow(`Item ${itemId} was modified concurrently`,);

    // The row survived (it still holds stock) and the rollback kept it intact.
    const row = await db
      .selectFrom("actor_items",)
      .select(["quantity",],)
      .where("id", "=", itemId,)
      .executeTakeFirst();

    expect(row?.quantity,).toBe(1,);
  });

  it("useBattleItem rejects unknown actors, targets, and items", async () => {
    const actorId = uid();
    await seedActor(db, createdBy, actorId,);
    await insertActorItems(db, actorId, "Healing Draught", "consumable" as never, {
      id: "dr-3",
      quantity: 1,
      metadata: healMeta(4,),
    },);

    const battle = await startBattle({ database: db, }, {
      chatId: uid(),
      createdBy,
      combatants: [makeCombatant(actorId, "Alice", false,),],
    },);

    await expect(useBattleItem({ database: db, }, {
      battleId: battle.id,
      actorId: "ghost",
      itemId: "dr-3",
    },),).rejects.toThrow("not in this battle",);

    await expect(useBattleItem({ database: db, }, {
      battleId: battle.id,
      actorId,
      targetId: "ghost",
      itemId: "dr-3",
    },),).rejects.toThrow("not in this battle",);

    await expect(useBattleItem({ database: db, }, {
      battleId: battle.id,
      actorId,
      itemId: "ghost item",
    },),).rejects.toThrow("No usable battle item",);
  });

  it("performSocialAction resolves a check and persists a log entry", async () => {
    const actorId = uid();
    await seedActor(db, createdBy, actorId,);
    const battle = await startBattle({ database: db, }, {
      chatId: uid(),
      createdBy,
      combatants: [makeCombatant(actorId, "Alice", false,), makeCombatant("orc", "Orc", true,),],
    },);

    const result = await performSocialAction({ database: db, }, {
      battleId: battle.id,
      action: "intimidate",
      actorId,
      targetId: "orc",
    },);

    expect(result.action,).toBe("intimidate",);
    expect(typeof result.success,).toBe("boolean",);
    expect(result.outcome.length,).toBeGreaterThan(0,);
    // Roster unchanged, log entry persisted.
    const reloaded = await getBattle({ database: db, }, battle.id,);
    expect(reloaded!.combatants.find((c,) => c.id === "orc")?.hp,).toBe(30,);
    expect(reloaded!.log.length,).toBeGreaterThan(battle.log.length,);
  });

  it("performSocialAction rejects targets outside the battle", async () => {
    const actorId = uid();
    await seedActor(db, createdBy, actorId,);
    const battle = await startBattle({ database: db, }, {
      chatId: uid(),
      createdBy,
      combatants: [makeCombatant(actorId, "Alice", false,),],
    },);

    await expect(performSocialAction({ database: db, }, {
      battleId: battle.id,
      action: "taunt",
      actorId,
      targetId: "ghost",
    },),).rejects.toThrow("not in this battle",);
  });
});
