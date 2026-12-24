// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct tests for character update helpers: avatar focus clamping and the
 * partial-update wardrobe consistency guard.
 */
import { describe, expect, test, } from "bun:test";

import { clampFocusPercent, rejectClearedCharacterFields, } from "./update-helpers";

const OUTFITS = JSON.stringify([
  { id: "casual", name: "Casual", descriptor: "Everyday clothes", },
  { id: "formal", name: "Formal", descriptor: "Evening wear", },
],);

describe("clampFocusPercent", () => {
  test("leaves an in-range number unchanged", () => {
    expect(clampFocusPercent(0,),).toBe(0,);
    expect(clampFocusPercent(37.5,),).toBe(37.5,);
    expect(clampFocusPercent(100,),).toBe(100,);
  });

  test("clamps values outside the 0-100 range", () => {
    expect(clampFocusPercent(-25,),).toBe(0,);
    expect(clampFocusPercent(150,),).toBe(100,);
  });

  test("falls back to 50 for non-finite numbers", () => {
    expect(clampFocusPercent(Number.NaN,),).toBe(50,);
    expect(clampFocusPercent(Number.POSITIVE_INFINITY,),).toBe(50,);
    expect(clampFocusPercent(Number.NEGATIVE_INFINITY,),).toBe(50,);
  });

  test("coerces numeric strings, falling back to 50 for unparseable values", () => {
    expect(clampFocusPercent("42",),).toBe(42,);
    expect(clampFocusPercent("not-a-number",),).toBe(50,);
    expect(clampFocusPercent(undefined,),).toBe(50,);
  });
});

describe("rejectClearedCharacterFields", () => {
  test("allows updates that touch neither wardrobe field", () => {
    expect(rejectClearedCharacterFields({ displayName: "Renamed", }, {},),).toBe(null,);
  });

  test("accepts a valid complete wardrobe pair", () => {
    const result = rejectClearedCharacterFields(
      { outfits: OUTFITS, defaultOutfit: "casual", },
      {},
    );

    expect(result,).toBe(null,);
  });

  test("merges a defaultOutfit-only update against stored outfits", () => {
    const result = rejectClearedCharacterFields(
      { defaultOutfit: "formal", },
      { outfits: OUTFITS, default_outfit: "casual", },
    );

    expect(result,).toBe(null,);
  });

  test("merges an outfits-only update against the stored default", () => {
    const result = rejectClearedCharacterFields(
      { outfits: JSON.stringify([{ id: "formal", },],), },
      { outfits: OUTFITS, default_outfit: "formal", },
    );

    expect(result,).toBe(null,);
  });

  test("rejects an outfits-only update whose ids no longer match the stored default", () => {
    const result = rejectClearedCharacterFields(
      { outfits: JSON.stringify([{ id: "formal", },],), },
      { outfits: OUTFITS, default_outfit: "casual", },
    );

    expect(result,).toBe('default_outfit "casual" must match an outfits[].id',);
  });

  test("rejects invalid outfits JSON", () => {
    expect(rejectClearedCharacterFields({ outfits: "{not json", defaultOutfit: "casual", }, {},),).toBe(
      "outfits must be valid JSON",
    );
  });

  test("rejects an empty catalog", () => {
    expect(rejectClearedCharacterFields({ outfits: "[]", defaultOutfit: "casual", }, {},),).toBe(
      "At least one outfit is required",
    );
  });

  test("rejects a catalog that is not a JSON array", () => {
    expect(rejectClearedCharacterFields({ outfits: "{}", defaultOutfit: "casual", }, {},),).toBe(
      "At least one outfit is required",
    );
  });

  test("rejects blank or missing outfits on both body and stored row", () => {
    expect(rejectClearedCharacterFields({ outfits: "  ", defaultOutfit: "casual", }, {},),).toBe(
      "At least one outfit is required",
    );

    expect(rejectClearedCharacterFields({ defaultOutfit: "casual", }, {},),).toBe(
      "At least one outfit is required",
    );
  });

  test("rejects a blank or missing default outfit", () => {
    expect(rejectClearedCharacterFields({ outfits: OUTFITS, defaultOutfit: "  ", }, {},),).toBe(
      "default_outfit is required",
    );

    expect(rejectClearedCharacterFields({ outfits: OUTFITS, }, {},),).toBe("default_outfit is required",);
  });

  test("rejects outfit entries without a non-empty id", () => {
    expect(
      rejectClearedCharacterFields({ outfits: JSON.stringify([{ name: "No id", },],), defaultOutfit: "x", }, {},),
    ).toBe("Each outfit must have a non-empty id",);

    expect(
      rejectClearedCharacterFields({ outfits: JSON.stringify([{ id: "", },],), defaultOutfit: "x", }, {},),
    ).toBe("Each outfit must have a non-empty id",);
  });

  test("rejects duplicate outfit ids", () => {
    const outfits = JSON.stringify([{ id: "dup", }, { id: "dup", },],);
    expect(rejectClearedCharacterFields({ outfits, defaultOutfit: "dup", }, {},),).toBe(
      'Duplicate outfit id "dup"',
    );
  });

  test("rejects a dangling default outfit", () => {
    expect(rejectClearedCharacterFields({ outfits: OUTFITS, defaultOutfit: "missing", }, {},),).toBe(
      'default_outfit "missing" must match an outfits[].id',
    );
  });
});
