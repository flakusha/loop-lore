// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { type FakeEl, installBattleDom, } from "../tests/battle-fake-dom";
import { renderBattleEndCard, } from "./end-card";

let restore: (() => void) | undefined;

afterEach(() => {
  restore?.();
  restore = undefined;
},);

describe("renderBattleEndCard", () => {
  test("renders deterministic summary lines as plain text", () => {
    restore = installBattleDom();
    const card = renderBattleEndCard({
      battleId: "b1",
      over: true,
      winner: "player",
      rounds: 3,
      survivors: ["Hero",],
      fallen: ["Ogre",],
      lines: ["**Combat over - the party win!**", "Rounds: 3 - Survivors: 1", "Fallen: Ogre",],
    },);

    const cardEl = card as unknown as FakeEl;
    expect(cardEl.dataset.testid,).toBe("battle-end-card",);
    expect(cardEl.children.map((row,) => row.textContent),).toEqual([
      "Combat over - the party win!",
      "Rounds: 3 - Survivors: 1",
      "Fallen: Ogre",
    ],);
  });

  test("renders prose after the deterministic lines", () => {
    restore = installBattleDom();
    const card = renderBattleEndCard({
      battleId: "b1",
      over: true,
      winner: "player",
      rounds: 3,
      survivors: ["Hero",],
      fallen: ["Ogre",],
      lines: ["**Combat over - the party win!**",],
      prose: "The dust settles over the field.",
    },);

    const cardEl = card as unknown as FakeEl;
    expect(cardEl.children.map((row,) => row.textContent),).toEqual([
      "Combat over - the party win!",
      "The dust settles over the field.",
    ],);
  });

  test("folds the complete battle log into a disclosure", () => {
    restore = installBattleDom();
    const card = renderBattleEndCard({
      battleId: "b1",
      over: true,
      winner: "player",
      rounds: 3,
      survivors: ["Hero",],
      fallen: ["Ogre",],
      lines: ["**Combat over - the party win!**",],
    }, [
      {
        type: "attack",
        damage: 8,
        critical: false,
        description: "Hero strikes the ogre.",
        roll: { natural: 15, modifier: 3, total: 18, dc: 14, hit: true, criticalMiss: false, },
      },
      { type: "heal", damage: 3, critical: false, description: "<script>alert(1)</script>", },
    ],);

    const cardEl = card as unknown as FakeEl;
    const details = cardEl.children.at(-1,)!;
    expect(details.tagName,).toBe("DETAILS",);
    expect(details.dataset.testid,).toBe("battle-end-card-log",);
    expect(details.children[0]!.textContent,).toBe("Battle log (2)",);

    const log = details.children[1]!;
    expect(log.className,).toBe("battle-log",);
    expect(log.children,).toHaveLength(2,);
    expect(log.children[0]!.children[1]!.textContent,).toBe("Hero strikes the ogre.",);
    expect(log.children[0]!.children[2]!.className,).toBe("battle-skill-check",);
    // Hostile text stays text: the log renderer never assigns innerHTML.
    expect(log.children[1]!.children[1]!.textContent,).toBe("<script>alert(1)</script>",);
  });
});
