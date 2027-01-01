// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import type { ActorCaps, ContextState, } from "../affordance/lookup";
import { checkEquipAffordance, } from "./affordance";

const CAPABLE: ActorCaps = {
  canEquipWeapon: true,
  canEquipArmor: true,
  canUseConsumables: true,
  canPickLocks: true,
  canRead: true,
  canSpeak: true,
  isAlive: true,
  inCombat: false,
};

const IN_REACH: ContextState = { inRange: true, hasLight: true, hasLineOfEffect: true, isHostile: false, };

describe("checkEquipAffordance", () => {
  test("allows a capable actor to equip a weapon or armor piece", async () => {
    expect(await checkEquipAffordance("sword-1", "weapon", CAPABLE, IN_REACH,),).toBeNull();
    expect(await checkEquipAffordance("mail-1", "armor", CAPABLE, IN_REACH,),).toBeNull();
  });

  test("denies with the category-specific reason when the cap is missing", async () => {
    const noWeapon = { ...CAPABLE, canEquipWeapon: false, };
    const noArmor = { ...CAPABLE, canEquipArmor: false, };

    expect(await checkEquipAffordance("sword-1", "weapon", noWeapon, IN_REACH,),).toBe("cannot equip weapon",);
    expect(await checkEquipAffordance("mail-1", "armor", noArmor, IN_REACH,),).toBe("cannot equip armor",);
  });

  test("slots outside the weapon/armor map are never gated here", async () => {
    const incapable: ActorCaps = { ...CAPABLE, canEquipWeapon: false, canEquipArmor: false, isAlive: false, };
    const outOfReach: ContextState = { ...IN_REACH, inRange: false, };

    expect(await checkEquipAffordance("ring-1", "accessory", incapable, outOfReach,),).toBeNull();
  });

  test("the universal range and alive gates fire before the equip guard", async () => {
    expect(
      await checkEquipAffordance("sword-1", "weapon", CAPABLE, { ...IN_REACH, inRange: false, },),
    ).toBe("target out of range",);

    expect(
      await checkEquipAffordance("sword-1", "weapon", { ...CAPABLE, isAlive: false, }, IN_REACH,),
    ).toBe("actor is not alive",);
  });

  test("out of range beats the category guard for armor as well", async () => {
    const noArmor = { ...CAPABLE, canEquipArmor: false, };
    const outOfReach: ContextState = { ...IN_REACH, inRange: false, };

    expect(await checkEquipAffordance("mail-1", "armor", noArmor, outOfReach,),).toBe("target out of range",);
  });
});
