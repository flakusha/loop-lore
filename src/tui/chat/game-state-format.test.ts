// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  formatHistory,
  formatLatest,
  formatLocationState,
  type GameStateLatest,
  LOCATION_STATE_FIELDS,
} from "./game-state-format";

const LATEST: GameStateLatest = {
  messageId: "m-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  state: {
    grid: { width: 10, height: 8, },
    entities: [{ id: "e-1", name: "Hero", kind: "pc", x: 1, y: 1, },],
    items: [{ id: "i-1", },],
    caption: "Tavern brawl",
  },
  analysis: {
    movements: [{ entityId: "e-1", from: { x: 1, y: 1, }, to: { x: 2, y: 1, }, },],
    added: ["e-2",],
    removed: ["e-9",],
  },
};

describe("game state formatting", () => {
  test("formats latest snapshot, history and location state", () => {
    expect(LOCATION_STATE_FIELDS,).toEqual([
      "weather",
      "time_of_day",
      "atmosphere",
      "description_override",
    ],);

    const latest = formatLatest(LATEST, { mapId: "map-1", originX: 0, originY: 0, cellSize: 1, },);
    expect(latest[0],).toBe("grid: 10x8 | entities: 1 | items: 1 | caption: Tavern brawl",);
    expect(latest,).toContain("captured: 2026-01-01T00:00:00.000Z (message m-1)",);
    expect(latest,).toContain("movement: 1 | added: 1 | removed: 1",);
    expect(latest,).toContain("- e-1: (1,1) -> (2,1)",);
    expect(latest,).toContain("added: e-2",);
    expect(latest,).toContain("removed: e-9",);
    expect(latest,).toContain("binding: map map-1 origin (0,0) cell 1",);

    const emptyLatest = formatLatest({ ...LATEST, analysis: null, }, null,);
    expect(emptyLatest,).toContain("movement: (no previous state)",);
    expect(emptyLatest.some((line,) => line.startsWith("binding:",)),).toBe(false,);

    expect(formatHistory([],),).toEqual(["history: (none)",],);
    expect(formatHistory([{ id: "g-1", messageId: null, createdAt: "2026-01-01T00:00:00.000Z", },],),).toEqual([
      "history (1):",
      "- 2026-01-01T00:00:00.000Z (message (none)) g-1",
    ],);

    const location = formatLocationState("loc-1", {
      location_id: "loc-1",
      weather: "rainy",
      time_of_day: null,
      atmosphere: "cozy",
      description_override: null,
      npcs_present: "[]",
      items_available: '["mug"]',
      hazards: null,
      updated_at: "2026-01-01T00:00:00.000Z",
    },);

    expect(location,).toContain("Location state — loc-1",);
    expect(location,).toContain("weather: rainy",);
    expect(location,).toContain("time_of_day: (unset)",);
    expect(location,).toContain("updated: 2026-01-01T00:00:00.000Z",);
  });
});
