// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import {
  checkThresholds,
  getLevelLabel,
  suggestRelationshipUpgrade,
} from "./levels";

describe("getLevelLabel", () => {
  test("scores below the first boundary stay Strangers", () => {
    expect(getLevelLabel(-5,),).toBe("Strangers",);
    expect(getLevelLabel(0,),).toBe("Strangers",);
    expect(getLevelLabel(9,),).toBe("Strangers",);
  });

  test("each boundary promotes at its exact threshold", () => {
    expect(getLevelLabel(10,),).toBe("Acquaintances",);
    expect(getLevelLabel(24,),).toBe("Acquaintances",);
    expect(getLevelLabel(25,),).toBe("Friends",);
    expect(getLevelLabel(40,),).toBe("Close Friends",);
    expect(getLevelLabel(54,),).toBe("Close Friends",);
    expect(getLevelLabel(55,),).toBe("Romantic Interest",);
    expect(getLevelLabel(70,),).toBe("Dating",);
    expect(getLevelLabel(84,),).toBe("Dating",);
    expect(getLevelLabel(85,),).toBe("Intimate",);
    expect(getLevelLabel(100,),).toBe("Soulbonded",);
    expect(getLevelLabel(150,),).toBe("Soulbonded",);
  });
});

describe("suggestRelationshipUpgrade", () => {
  test("maps the top bands to relationship types", () => {
    expect(suggestRelationshipUpgrade(85,),).toBe("romantic",);
    expect(suggestRelationshipUpgrade(120,),).toBe("romantic",);
    expect(suggestRelationshipUpgrade(70,),).toBe("romantic_interest",);
    expect(suggestRelationshipUpgrade(40,),).toBe("friend",);
  });

  test("below the close-friends band suggests nothing", () => {
    expect(suggestRelationshipUpgrade(39,),).toBeUndefined();
    expect(suggestRelationshipUpgrade(0,),).toBeUndefined();
  });
});

describe("checkThresholds", () => {
  test("fires every newly crossed threshold in band order", () => {
    const reached = checkThresholds(5, 30, [],);
    expect(reached.map((entry,) => entry.label),).toEqual(["acquaintances", "friends",],);
    expect(reached[1],).toEqual({
      level: 25,
      label: "friends",
      unlock: "New interactions unlocked at friends level",
      npcReaction: "friends threshold reached",
      gameplayEffects: ["Intimacy level: friends",],
    },);
  });

  test("landing exactly on a boundary counts as crossing it", () => {
    expect(checkThresholds(24, 25, [],).map((entry,) => entry.label),).toEqual(["friends",],);
    // Starting exactly at the boundary is not a crossing.
    expect(checkThresholds(25, 25, [],),).toEqual([],);
  });

  test("already-unlocked thresholds are suppressed", () => {
    const reached = checkThresholds(5, 30, [10,],);
    expect(reached.map((entry,) => entry.label),).toEqual(["friends",],);
  });

  test("score decreases fire nothing", () => {
    expect(checkThresholds(50, 10, [],),).toEqual([],);
    expect(checkThresholds(30, 30, [],),).toEqual([],);
  });
});
