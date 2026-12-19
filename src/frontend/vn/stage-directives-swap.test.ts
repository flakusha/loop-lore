// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Coverage for the previously discarded `swap` stage directive. */
import { describe, expect, test, } from "bun:test";
import { createRoster, resolveSpriteUrl, } from "./sprite-stage";
import {
  applyStageDirectives,
  deriveStageDirectives,
  type SceneCastView,
} from "./stage-directives";

function roster() {
  return createRoster([
    { characterId: "rin", name: "Rin", avatarAssetId: "base", emotionVariants: { Happy: "happy-asset", }, },
    { characterId: "kai", name: "Kai", avatarAssetId: "kai-base", },
  ],);
}

describe("swap stage directive", () => {
  test("records the resolved variant without losing the base sprite", () => {
    const cast = roster();
    applyStageDirectives(cast, [{ kind: "swap", characterId: "rin", emotion: "happy", },],);

    const rin = cast.entries.find((e,) => e.characterId === "rin")!;
    expect(resolveSpriteUrl(rin, "happy",),).toBe("/api/v1/assets/happy-asset/thumb",);
    expect(rin.avatarAssetId,).toBe("base",);
    expect(resolveSpriteUrl(rin, "calm",),).toBe("/api/v1/assets/base/thumb",);
  });

  test("unknown ids and repeated swaps are no-ops", () => {
    const cast = roster();
    applyStageDirectives(cast, [{ kind: "swap", characterId: "ghost", emotion: "happy", },],);
    expect(cast.entries[1]?.emotionVariants,).toBeUndefined();

    applyStageDirectives(cast, [{ kind: "swap", characterId: "kai", emotion: "sad", },],);
    const once = resolveSpriteUrl(cast.entries[1]!, "sad",);
    applyStageDirectives(cast, [{ kind: "swap", characterId: "kai", emotion: "sad", },],);
    expect(resolveSpriteUrl(cast.entries[1]!, "sad",),).toBe(once,);
    expect(cast.entries[1]?.avatarAssetId,).toBe("kai-base",);
  });

  test("an emotion change still derives a swap", () => {
    const prev: SceneCastView = { cast: roster().entries, speakerId: "rin", emotion: "happy", };
    const next: SceneCastView = { cast: roster().entries, speakerId: "rin", emotion: "sad", };
    expect(deriveStageDirectives(prev, next,),).toContainEqual({
      kind: "swap",
      characterId: "rin",
      emotion: "sad",
    },);
  });
});
