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
});
