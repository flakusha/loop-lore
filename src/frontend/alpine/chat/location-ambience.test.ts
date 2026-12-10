import { describe, expect, test, } from "bun:test";

import { deriveLocationAmbience, NEUTRAL_AMBIENCE, } from "./location-ambience";

const SAFE_MOODS: Record<string, true> = {
  neutral: true,
  warm: true,
  verdant: true,
  aquatic: true,
  nocturnal: true,
  tense: true,
  ethereal: true,
  urban: true,
};

describe("deriveLocationAmbience", () => {
  test("returns neutral for missing/unknown input", () => {
    expect(deriveLocationAmbience(null,),).toEqual(NEUTRAL_AMBIENCE,);
    expect(deriveLocationAmbience(undefined,),).toEqual(NEUTRAL_AMBIENCE,);
    expect(deriveLocationAmbience({},),).toEqual(NEUTRAL_AMBIENCE,);
    expect(deriveLocationAmbience({ name: "  ", kind: "", },),).toEqual(NEUTRAL_AMBIENCE,);
  });

  test("derives from location kind when no mood fields exist", () => {
    expect(deriveLocationAmbience({ name: "Old Keep", kind: "building", },).mood,).toBe("warm",);
    expect(deriveLocationAmbience({ name: "North Wilds", kind: "region", },).mood,).toBe("verdant",);
    expect(deriveLocationAmbience({ name: "Astral Rift", kind: "pocket", },).mood,).toBe("ethereal",);
    expect(deriveLocationAmbience({ name: "Ferry", kind: "transport", },).mood,).toBe("aquatic",);
    expect(deriveLocationAmbience({ name: "Market Square", kind: "settlement", },).mood,).toBe("urban",);
  });

  test("uses atmosphere/weather/time_of_day signals when present", () => {
    expect(deriveLocationAmbience({ name: "Hall", atmosphere: "cozy and calm", },).mood,).toBe("warm",);
    expect(deriveLocationAmbience({ name: "Pass", weather: "heavy storm", },).mood,).toBe("tense",);
    expect(deriveLocationAmbience({ name: "Road", timeOfDay: "night", },).mood,).toBe("nocturnal",);
    expect(deriveLocationAmbience({ name: "Bay", weather: "fog", },).mood,).toBe("aquatic",);
  });

  test("falls back to deterministic name-based mood for unknown kinds", () => {
    const a = deriveLocationAmbience({ name: "Mysterious Place", kind: "unknown-kind", },);
    const b = deriveLocationAmbience({ name: "Mysterious Place", kind: "unknown-kind", },);
    expect(a,).toEqual(b,);
    expect(a.mood in SAFE_MOODS,).toBe(true,);
  });

  test("never emits user content and always returns safe palette values", () => {
    const out = deriveLocationAmbience({
      name: "<script>alert(1)</script>",
      kind: 'building" onclick="x()',
      atmosphere: "dark <img src=x onerror=alert(1)>",
      description: "javascript:alert(1)",
    },);

    expect(out.mood in SAFE_MOODS,).toBe(true,);
    expect(out.accent,).toMatch(/^#[0-9a-f]{6}$|^rgba\(/,);
    expect(out.glow,).toMatch(/^rgba\(/,);
    expect(out.mood,).not.toContain("<",);
    expect(out.mood,).not.toContain('"',);
  });
});
