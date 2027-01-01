// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct behavioural tests for the DB-row -> DTO mappers in helpers.ts
 * (pure, no DB, no network).
 */
import { describe, expect, test, } from "bun:test";
import type { Selectable, } from "kysely";
import type { DB, } from "../../../db/schema";
import { rowToArousal, rowToDesireProfile, rowToSkill, } from "./helpers";
import type { ArousalModifier, } from "./types";

type DesireRow = Selectable<DB["character_desire_profile"]>;
type SkillRow = Selectable<DB["character_seduction_skills"]>;
type ArousalRow = Selectable<DB["character_arousal"]>;

function desireRow(overrides: Partial<DesireRow> = {},): DesireRow {
  return {
    id: "desire-1",
    actor_id: "actor-1",
    turn_ons: JSON.stringify(["smile", "wit",],),
    turn_offs: JSON.stringify(["rudeness",],),
    fetishes: JSON.stringify(["praise",],),
    hard_limits: JSON.stringify(["betrayal",],),
    current_desire: 42,
    desire_decay_rate: 0.05,
    desire_buildup_rate: 0.15,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-02T00:00:00.000Z",
    world_id: "world-1",
    ...overrides,
  };
}

function skillRow(overrides: Partial<SkillRow> = {},): SkillRow {
  return {
    id: "skill-1",
    actor_id: "actor-1",
    skill_category: "foreplay",
    skill_name: "Gentle Touch",
    level: 3,
    xp: 120,
    xp_to_next: 200,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-02T00:00:00.000Z",
    world_id: "world-1",
    ...overrides,
  };
}

function arousalRow(overrides: Partial<ArousalRow> = {},): ArousalRow {
  return {
    id: "arousal-1",
    actor_id: "actor-1",
    world_id: "world-1",
    level: 35,
    buildup_rate: 1.5,
    decay_rate: 0.25,
    modifiers: JSON.stringify([
      { source: "praise", multiplier: 1.5, duration: 3, remainingTurns: 2, },
    ],),
    last_update: "2026-01-03T00:00:00.000Z",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-02T00:00:00.000Z",
    ...overrides,
  };
}

describe("rowToDesireProfile", () => {
  test("maps every snake_case field to its camelCase DTO field", () => {
    const row = desireRow({
      id: "desire-9",
      actor_id: "actor-9",
      turn_ons: JSON.stringify(["voice",],),
      turn_offs: JSON.stringify(["loud",],),
      fetishes: JSON.stringify(["bondage",],),
      hard_limits: JSON.stringify(["pain",],),
      current_desire: 77,
      desire_decay_rate: 0.02,
      desire_buildup_rate: 0.33,
      created_at: "2026-02-01T00:00:00.000Z",
      updated_at: "2026-02-02T00:00:00.000Z",
    },);

    expect(rowToDesireProfile(row,),).toEqual({
      id: "desire-9",
      actorId: "actor-9",
      turnOns: ["voice",],
      turnOffs: ["loud",],
      fetishes: ["bondage",],
      hardLimits: ["pain",],
      currentDesire: 77,
      desireDecayRate: 0.02,
      desireBuildupRate: 0.33,
      createdAt: "2026-02-01T00:00:00.000Z",
      updatedAt: "2026-02-02T00:00:00.000Z",
    },);
  });

  test("parses valid JSON object columns through jsonParseOr untouched", () => {
    const row = desireRow({
      turn_ons: JSON.stringify({ type: "object", },),
      turn_offs: JSON.stringify({ nested: [1, 2,], },),
    },);

    const result = rowToDesireProfile(row,);

    expect(result.turnOns,).toEqual({ type: "object", } as unknown as string[],);
    expect(result.turnOffs,).toEqual({ nested: [1, 2,], } as unknown as string[],);
  });

  test("falls back to [] on invalid JSON and empty strings in every JSON column", () => {
    const row = desireRow({
      turn_ons: "not json",
      turn_offs: "",
      fetishes: "{broken",
      hard_limits: "   ",
    },);

    const result = rowToDesireProfile(row,);

    expect(result.turnOns,).toEqual([],);
    expect(result.turnOffs,).toEqual([],);
    expect(result.fetishes,).toEqual([],);
    expect(result.hardLimits,).toEqual([],);
  });

  test("JSON null parses to null rather than the [] fallback", () => {
    // jsonParseOr only falls back when JSON.parse throws; "null" parses.
    const row = desireRow({ turn_ons: "null", turn_offs: "null", fetishes: "null", hard_limits: "null", },);

    const result = rowToDesireProfile(row,);

    expect(result.turnOns as unknown,).toBeNull();
    expect(result.turnOffs as unknown,).toBeNull();
    expect(result.fetishes as unknown,).toBeNull();
    expect(result.hardLimits as unknown,).toBeNull();
  });
});

describe("rowToSkill", () => {
  test("maps every snake_case field to its camelCase DTO field", () => {
    const row = skillRow({
      id: "skill-9",
      actor_id: "actor-9",
      skill_category: "dominance",
      skill_name: "Commanding Voice",
      level: 7,
      xp: 640,
      xp_to_next: 700,
      created_at: "2026-03-01T00:00:00.000Z",
      updated_at: "2026-03-02T00:00:00.000Z",
    },);

    expect(rowToSkill(row,),).toEqual({
      id: "skill-9",
      actorId: "actor-9",
      category: "dominance",
      name: "Commanding Voice",
      level: 7,
      xp: 640,
      xpToNext: 700,
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-02T00:00:00.000Z",
    },);
  });

  test("passes zeroed counters through without fabricating defaults", () => {
    const row = skillRow({ level: 0, xp: 0, xp_to_next: 0, },);

    const result = rowToSkill(row,);

    expect(result.level,).toBe(0,);
    expect(result.xp,).toBe(0,);
    expect(result.xpToNext,).toBe(0,);
  });
});

describe("rowToArousal", () => {
  test("maps every snake_case field to its camelCase DTO field", () => {
    const modifiers = [{ source: "scent", multiplier: 2, duration: 4, remainingTurns: 3, },];
    const row = arousalRow({
      id: "arousal-9",
      actor_id: "actor-9",
      world_id: null,
      level: 88,
      buildup_rate: 2.5,
      decay_rate: 0.75,
      modifiers: JSON.stringify(modifiers,),
      last_update: "2026-04-03T00:00:00.000Z",
      created_at: "2026-04-01T00:00:00.000Z",
      updated_at: "2026-04-02T00:00:00.000Z",
    },);

    expect(rowToArousal(row,),).toEqual({
      id: "arousal-9",
      actorId: "actor-9",
      worldId: null,
      level: 88,
      buildupRate: 2.5,
      decayRate: 0.75,
      modifiers,
      lastUpdate: "2026-04-03T00:00:00.000Z",
      createdAt: "2026-04-01T00:00:00.000Z",
      updatedAt: "2026-04-02T00:00:00.000Z",
    },);
  });

  test("keeps a non-null world_id", () => {
    expect(rowToArousal(arousalRow({ world_id: "world-42", },),).worldId,).toBe("world-42",);
  });

  test("falls back to [] on invalid JSON or empty modifiers", () => {
    expect(rowToArousal(arousalRow({ modifiers: "oops", },),).modifiers,).toEqual([],);
    expect(rowToArousal(arousalRow({ modifiers: "", },),).modifiers,).toEqual([],);
  });

  test("parses a valid JSON object modifiers column through jsonParseOr", () => {
    expect(rowToArousal(arousalRow({ modifiers: JSON.stringify({ bonus: 2, },), },),).modifiers,).toEqual({
      bonus: 2,
    } as unknown as ArousalModifier[],);
  });
});
