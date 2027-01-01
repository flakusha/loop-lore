// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Avatar scoring: weighted tag matches, rule multipliers and the primary
 * tiebreak, asserted directly against calculateAvatarScore.
 */
import { describe, expect, test, } from "bun:test";
import type { AvatarTagType, } from "../../../db/enums";
import { calculateAvatarScore, } from "./selection";
import type { Avatar, AvatarSelectionContext, } from "./types";

const WEIGHTS: Record<AvatarTagType, number> = {
  emotion: 0.4,
  mood: 0.3,
  action: 0.2,
  location: 0.1,
  time: 0.05,
  outfit: 0.05,
};

function makeAvatar(tags: Partial<Record<AvatarTagType, string>>, isPrimary = false,): Avatar {
  return {
    id: "av-1",
    actorId: "actor-1",
    assetId: "asset-1",
    label: "test",
    tags,
    isPrimary,
    sortOrder: 0,
    createdAt: "2026-12-24T00:00:00.000Z",
    updatedAt: "2026-12-24T00:00:00.000Z",
  };
}

describe("calculateAvatarScore", () => {
  test("adds weighted contributions for matching tags case-insensitively", () => {
    const avatar = makeAvatar({ emotion: "happy", mood: "calm", action: "run", },);
    const context: AvatarSelectionContext = { emotion: "Happy", mood: "calm", location: "tavern", };

    expect(calculateAvatarScore(avatar, context, WEIGHTS, "weighted",),).toBeCloseTo(70,);
  });

  test("a tag value mismatch contributes zero and an unmatched avatar scores zero", () => {
    const mismatch = makeAvatar({ emotion: "sad", },);
    const empty = makeAvatar({},);

    expect(calculateAvatarScore(mismatch, { emotion: "happy", }, WEIGHTS, "weighted",),).toBe(0,);
    expect(calculateAvatarScore(empty, { emotion: "happy", }, WEIGHTS, "weighted",),).toBe(0,);
  });

  test("emotion_first multiplies the score by 1.5 when both sides carry an emotion", () => {
    const avatar = makeAvatar({ emotion: "happy", mood: "calm", },);
    const context: AvatarSelectionContext = { emotion: "happy", mood: "calm", };

    expect(calculateAvatarScore(avatar, context, WEIGHTS, "emotion_first",),).toBeCloseTo(105,);
  });

  test("mood_first and action_first boost only their own tag", () => {
    const moodAvatar = makeAvatar({ emotion: "happy", mood: "calm", },);
    const actionAvatar = makeAvatar({ emotion: "happy", action: "run", },);
    const context: AvatarSelectionContext = { emotion: "happy", mood: "calm", action: "run", };

    expect(calculateAvatarScore(moodAvatar, context, WEIGHTS, "mood_first",),).toBeCloseTo((40 + 30) * 1.5,);
    expect(calculateAvatarScore(actionAvatar, context, WEIGHTS, "action_first",),).toBeCloseTo((40 + 20) * 1.5,);
  });

  test("context_first boosts on a matching location or time tag", () => {
    const locationAvatar = makeAvatar({ location: "tavern", },);
    const timeAvatar = makeAvatar({ time: "night", },);

    expect(
      calculateAvatarScore(locationAvatar, { location: "tavern", }, WEIGHTS, "context_first",),
    ).toBeCloseTo(15,);

    expect(
      calculateAvatarScore(timeAvatar, { time: "night", }, WEIGHTS, "context_first",),
    ).toBeCloseTo(7.5,);
  });

  test("the primary bonus adds 0.1 after multipliers and 0.1 alone stays below the 1.0 threshold", () => {
    const boostedPrimary = makeAvatar({ emotion: "happy", }, true,);
    const barePrimary = makeAvatar({}, true,);

    expect(
      calculateAvatarScore(boostedPrimary, { emotion: "happy", }, WEIGHTS, "emotion_first",),
    ).toBeCloseTo(60.1,);

    expect(calculateAvatarScore(barePrimary, { emotion: "happy", }, WEIGHTS, "emotion_first",),).toBeCloseTo(0.1,);
  });
});
