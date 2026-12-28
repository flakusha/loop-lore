// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for routes/world-import/bundle-coerce.ts — pure bundle-row coercion
 * and id remapping used by the world bundle import.
 */
import { describe, expect, test, } from "bun:test";
import { enumOr, remapAudienceScope, remapQuestRewards, } from "./bundle-coerce";

const KINDS = { standard: "standard", special: "special", } as const;

describe("enumOr", () => {
  test("passes through a value that is in the vocabulary", () => {
    expect(enumOr("special", KINDS, "kind", "standard",),).toBe("special",);
  });

  test("falls back to the default for an absent or out-of-vocabulary value", () => {
    expect(enumOr(undefined, KINDS, "kind", "standard",),).toBe("standard",);
    expect(enumOr(null, KINDS, "kind", "standard",),).toBe("standard",);
    expect(enumOr("arcane", KINDS, "kind", "standard",),).toBe("standard",);
  });

  test("matches values, not keys", () => {
    expect(enumOr("KINDS", KINDS, "kind", "special",),).toBe("special",);
  });
});

describe("remapAudienceScope", () => {
  const map = new Map([["loc-old", "loc-new",],],);

  test("rewrites a location subject through the id map and keeps the rest of the scope", () => {
    const raw = JSON.stringify({ subject: { kind: "location", locationId: "loc-old", }, depth: 2, },);

    expect(JSON.parse(remapAudienceScope(raw, map,) ?? "{}",),).toEqual({
      subject: { kind: "location", locationId: "loc-new", },
      depth: 2,
    },);
  });

  test("clears the scope when the location subject is not in the map", () => {
    const raw = JSON.stringify({ subject: { kind: "location", locationId: "loc-gone", }, },);

    expect(remapAudienceScope(raw, map,),).toBeNull();
  });

  test("leaves non-location scopes, malformed JSON and empty input untouched", () => {
    const actorScope = JSON.stringify({ subject: { kind: "actor", actorId: "a1", }, },);

    expect(remapAudienceScope(actorScope, map,),).toBe(actorScope,);
    expect(remapAudienceScope("{not json", map,),).toBe("{not json",);
    expect(remapAudienceScope("[1,2]", map,),).toBe("[1,2]",);
    expect(remapAudienceScope(null, map,),).toBeNull();
    expect(remapAudienceScope("", map,),).toBe("",);
  });
});

describe("remapQuestRewards", () => {
  const map = new Map([["q-old", "q-new",],],);

  test("rewrites unlockQuests ids and drops unmapped ones while keeping other rewards", () => {
    const raw = JSON.stringify({ xp: 10, unlockQuests: ["q-old", "q-gone", 7,], items: ["sword",], },);

    expect(JSON.parse(remapQuestRewards(raw, map,),),).toEqual({
      xp: 10,
      unlockQuests: ["q-new",],
      items: ["sword",],
    },);
  });

  test("keeps rewards without an unlockQuests array and malformed JSON verbatim", () => {
    const noUnlocks = JSON.stringify({ xp: 10, },);
    expect(remapQuestRewards(noUnlocks, map,),).toBe(noUnlocks,);

    expect(remapQuestRewards("{oops", map,),).toBe("{oops",);
  });
});
