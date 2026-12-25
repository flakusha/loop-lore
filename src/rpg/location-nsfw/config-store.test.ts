// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import {
  defaultAtmosphere,
  defaultRisks,
  type LocationNsfwRow,
  mapRowToConfig,
} from "./config-store";

function row(overrides: Partial<LocationNsfwRow> = {},): LocationNsfwRow {
  return {
    id: "cfg-1",
    location_id: "loc-1",
    location_type: "tavern",
    privacy_level: "semi_private",
    discovery_chance: 25,
    atmosphere: JSON.stringify({ romantic: 70, dangerous: 10, comfortable: 60, exotic: 30, seedy: 20, },),
    equipment: JSON.stringify(["bed", "lock",],),
    risks: JSON.stringify({ discovery: 15, injury: 5, arrest: 0, reputation: 8, },),
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-02T00:00:00.000Z",
    ...overrides,
  };
}

describe("location-nsfw config-store", () => {
  test("defaultAtmosphere returns the documented baseline as a fresh object", () => {
    const first = defaultAtmosphere();
    expect(first,).toEqual({ romantic: 50, dangerous: 0, comfortable: 50, exotic: 0, seedy: 0, },);

    first.romantic = 99;
    expect(defaultAtmosphere().romantic,).toBe(50,);
  });

  test("defaultRisks returns the documented baseline as a fresh object", () => {
    const first = defaultRisks();
    expect(first,).toEqual({ discovery: 10, injury: 0, arrest: 0, reputation: 5, },);

    first.discovery = 99;
    expect(defaultRisks().discovery,).toBe(10,);
  });

  test("mapRowToConfig maps snake_case columns to camelCase and parses JSON columns", () => {
    expect(mapRowToConfig(row(),),).toEqual({
      id: "cfg-1",
      locationId: "loc-1",
      locationType: "tavern",
      privacyLevel: "semi_private",
      discoveryChance: 25,
      atmosphere: { romantic: 70, dangerous: 10, comfortable: 60, exotic: 30, seedy: 20, },
      equipment: ["bed", "lock",],
      risks: { discovery: 15, injury: 5, arrest: 0, reputation: 8, },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    },);
  });

  test("mapRowToConfig falls back to defaults and an empty list on malformed JSON", () => {
    const mapped = mapRowToConfig(
      row({ atmosphere: "{oops", equipment: "not json", risks: "{bad", },),
    );

    expect(mapped.atmosphere,).toEqual({ romantic: 50, dangerous: 0, comfortable: 50, exotic: 0, seedy: 0, },);
    expect(mapped.equipment,).toEqual([],);
    expect(mapped.risks,).toEqual({ discovery: 10, injury: 0, arrest: 0, reputation: 5, },);
  });

  test("fallback defaults are not shared between mapped configs", () => {
    const first = mapRowToConfig(row({ atmosphere: "{oops", risks: "{bad", },),);
    first.atmosphere.romantic = 1;
    first.risks.discovery = 1;

    const second = mapRowToConfig(row({ atmosphere: "{oops", risks: "{bad", },),);
    expect(second.atmosphere.romantic,).toBe(50,);
    expect(second.risks.discovery,).toBe(10,);
  });
});
