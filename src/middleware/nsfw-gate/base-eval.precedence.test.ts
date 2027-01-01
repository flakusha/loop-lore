// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression: gate-stage precedence of `evaluateNsfwBase` (base-eval.ts).
 *
 * When a principal fails MORE than one gate stage the reported reason must be
 * the FIRST failing stage in the code's fixed order:
 *   nsfw_disabled → user_not_found → banned → blocked → age stage
 * (age stage itself: age_gate_not_accepted before `underage:<age>`).
 *
 * A refactor that reorders the early returns (e.g. checking the age component
 * before the moderation state, or the config toggle last) would silently
 * change which reason surfaces to users and audit logs. These tests pin it.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { initAgeGate, } from "../../age-gate/controller";
import { AgeGateMode, } from "../../db/enums";
import { calculateAge, } from "../../utils/date";
import { evaluateNsfwBase, type GateInputs, } from "./base-eval";

/** Adult fixture: birth date ~1990, accepted. */
const adult: GateInputs = {
  birthDate: "1990-01-01",
  ageGateAcceptedAt: "2026-01-01T00:00:00Z",
  accessStatus: null,
};

/** 11 years ago today, UTC — keeps the minor fixture date-robust forever. */
function minorBirthDate(): string {
  const now = new Date();
  now.setUTCFullYear(now.getUTCFullYear() - 11,);
  return now.toISOString().slice(0, 10,);
}

/** Minor fixture: accepted the gate, under 18. */
const acceptedMinor: GateInputs = {
  birthDate: minorBirthDate(),
  ageGateAcceptedAt: "2026-01-01T00:00:00Z",
  accessStatus: null,
};

/** Adult who never accepted the age gate. */
const neverAccepted: GateInputs = {
  birthDate: "1990-01-01",
  ageGateAcceptedAt: null,
  accessStatus: null,
};

/** Minor who ALSO never accepted — fails the age stage twice over. */
const minorNeverAccepted: GateInputs = {
  birthDate: minorBirthDate(),
  ageGateAcceptedAt: null,
  accessStatus: null,
};

describe("evaluateNsfwBase stage precedence", () => {
  beforeEach(() => {
    initAgeGate({ enabled: true, minimumAge: 18, mode: AgeGateMode.SelfDeclaration, },);
  },);

  afterEach(() => {
    initAgeGate({ enabled: false, minimumAge: 18, mode: AgeGateMode.None, },);
  },);

  test("nsfw_disabled wins over moderation state, acceptance, and age", () => {
    for (
      const inputs of [
        { ...adult, accessStatus: "banned" as const, },
        { ...adult, accessStatus: "blocked" as const, },
        acceptedMinor,
        neverAccepted,
        minorNeverAccepted,
      ]
    ) {
      expect(evaluateNsfwBase({ allowNsfw: false, }, inputs,),).toEqual(
        { allowed: false, reason: "nsfw_disabled", },
      );
    }
  });

  test("user_not_found wins over the age stage", () => {
    expect(evaluateNsfwBase({ allowNsfw: true, }, undefined,),).toEqual(
      { allowed: false, reason: "user_not_found", },
    );
  });

  test("banned wins over blocked; both win over the age stage", () => {
    expect(
      evaluateNsfwBase({ allowNsfw: true, }, { ...acceptedMinor, accessStatus: "banned", },),
    ).toEqual({ allowed: false, reason: "banned", },);

    expect(
      evaluateNsfwBase({ allowNsfw: true, }, { ...acceptedMinor, accessStatus: "blocked", },),
    ).toEqual({ allowed: false, reason: "blocked", },);
  });

  test("missing acceptance is reported before the underage diagnostic", () => {
    expect(evaluateNsfwBase({ allowNsfw: true, }, minorNeverAccepted,),).toEqual(
      { allowed: false, reason: "age_gate_not_accepted", },
    );
  });

  test("accepted minor reports the underage:<age> diagnostic with the real age", () => {
    const result = evaluateNsfwBase({ allowNsfw: true, }, acceptedMinor,);
    const age = calculateAge(acceptedMinor.birthDate!,);
    expect(result.allowed,).toBe(false,);
    expect(result.reason,).toBe(`underage:${age}`,);
  });

  test("ignoreModeration skips the moderation stage but not the age stage", () => {
    const bannedMinor: GateInputs = { ...acceptedMinor, accessStatus: "banned", };
    expect(
      evaluateNsfwBase({ allowNsfw: true, }, bannedMinor, { ignoreModeration: true, },),
    ).toEqual({ allowed: false, reason: `underage:${calculateAge(acceptedMinor.birthDate!,)}`, },);

    const bannedAdult: GateInputs = { ...adult, accessStatus: "banned", };
    expect(
      evaluateNsfwBase({ allowNsfw: true, }, bannedAdult, { ignoreModeration: true, },),
    ).toEqual({ allowed: true, },);
  });
});
