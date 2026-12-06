// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * src/rpg/level/award.test.ts — pure sheet math for one grant.
 *
 * Pins the zero-grant no-op, the level-up HP/ASI accrual, and the
 * never-decrease-level guard for xp/level pairs that disagree with the
 * threshold table.
 */
import { describe, expect, test, } from "bun:test";
import { xpForLevel, } from "../xp/calculation.js";
import { computeSheetUpdate, type LedgerGrant, type StatsRow, } from "./award.js";

function row(overrides: Partial<StatsRow> = {},): StatsRow {
  return {
    id: "stats-1",
    actor_id: "actor-1",
    level: 1,
    hp: 8,
    max_hp: 8,
    str: 10,
    dex: 10,
    con: 10,
    int: 10,
    wis: 10,
    cha: 10,
    hit_dice: JSON.stringify({ die: 8, },),
    xp: 0,
    xp_to_next: 300,
    pending_asi: 0,
    ...overrides,
  };
}

function grant(amount: number,): LedgerGrant {
  return {
    actorId: "actor-1",
    source: "test",
    amount,
  };
}

describe("computeSheetUpdate", () => {
  test("a zero grant leaves the sheet untouched", () => {
    const stats = row();

    const computed = computeSheetUpdate(stats, grant(0,),);

    expect(computed.newLevel,).toBe(1,);
    expect(computed.newXp,).toBe(0,);
    expect(computed.hpGained,).toBe(0,);
    expect(computed.asiGranted,).toBe(0,);
  });

  test("crossing a threshold levels up with HP for every gained level", () => {
    const stats = row();
    const amount = xpForLevel(2,) - stats.xp;

    const computed = computeSheetUpdate(stats, grant(amount,),);

    expect(computed.newLevel,).toBe(2,);
    expect(computed.newXp,).toBe(xpForLevel(2,),);
    expect(computed.hpGained,).toBeGreaterThan(0,);
    expect(computed.persistedXpToNext,).toBe(xpForLevel(3,) - computed.newXp,);
  });

  test("never decreases a persisted level that overshoots the XP table", () => {
    const stats = row({ level: 5, xp: 0, },);

    const computed = computeSheetUpdate(stats, grant(0,),);

    expect(computed.newLevel,).toBe(5,);
    expect(computed.hpGained,).toBe(0,);
    expect(computed.asiGranted,).toBe(0,);
  });
});
