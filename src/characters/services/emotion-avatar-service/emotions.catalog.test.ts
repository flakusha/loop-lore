// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the built-in emotion catalog resolver.
 */
import { describe, expect, test, } from "bun:test";
import { EMOTION_ORDINAL, EmotionType, } from "../../../db/enums";
import { DEFAULT_EMOTIONS, resolveEmotionCatalog, } from "./emotions";

describe("resolveEmotionCatalog", () => {
  test("returns the 18 built-in emotions in stable ordinal order", () => {
    const catalog = resolveEmotionCatalog();

    expect(catalog.length,).toBe(18,);
    const expectedKeys = Object.values(EmotionType,).sort(
      (a, b,) => EMOTION_ORDINAL[a] - EMOTION_ORDINAL[b],
    );

    expect(catalog.map((entry,) => entry.key),).toEqual(expectedKeys,);
    for (let i = 1; i < catalog.length; i++) {
      expect(EMOTION_ORDINAL[catalog[i]!.key],).toBeGreaterThan(
        EMOTION_ORDINAL[catalog[i - 1]!.key],
      );
    }
  });

  test("each entry carries key, label, intent, defaultForBatch and enabled", () => {
    for (const entry of resolveEmotionCatalog()) {
      expect(entry.key,).toBeDefined();
      expect(entry.label,).toBe(entry.key.charAt(0,).toUpperCase() + entry.key.slice(1,),);
      expect(typeof entry.intent,).toBe("string",);
      expect(entry.intent.length,).toBeGreaterThan(0,);
      expect(typeof entry.defaultForBatch,).toBe("boolean",);
      expect(entry.enabled,).toBe(true,);
    }
  });

  test("exactly the 8 default emotions are flagged defaultForBatch", () => {
    const flagged = resolveEmotionCatalog()
      .filter((entry,) => entry.defaultForBatch)
      .map((entry,) => entry.key)
      .sort();

    expect(flagged.length,).toBe(8,);
    expect(flagged,).toEqual([...DEFAULT_EMOTIONS,].sort(),);
  });

  test("optional overlay map overrides the intent for a matching key", () => {
    const catalog = resolveEmotionCatalog({
      happy: { asset: "happy.png", intent: "custom happy intent", },
    },);

    const happy = catalog.find((entry,) => entry.key === "happy");

    expect(happy?.intent,).toBe("custom happy intent",);
    const sad = catalog.find((entry,) => entry.key === "sad");
    expect(sad?.intent.length,).toBeGreaterThan(0,);
  });
});
