// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The `swap` arm records the speaker expression on the roster so sprite
 * resolution stops falling back to the base sprite.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { type FakeDom, installVnFakeDom, } from "../tests/vn-fake-dom";
import {
  assignStageSlots,
  buildStageElement,
  createRoster,
  resolveSpriteUrl,
  type SpriteRoster,
} from "./sprite-stage";
import { applyStageDirectives, deriveStageDirectives, type SceneCastView, } from "./stage-directives";

let dom: FakeDom;
beforeEach(() => {
  dom = installVnFakeDom();
},);

afterEach(() => {
  dom.restore();
},);

function rosterWithVariant(): SpriteRoster {
  return createRoster([{
    characterId: "rin",
    name: "Rin",
    avatarAssetId: "base-1",
    emotionVariants: { Happy: "happy-9", },
  },],);
}

describe("stage directive swap arm", () => {
  test("applied swap selects the emotion variant without a scene emotion", () => {
    const roster = rosterWithVariant();
    applyStageDirectives(roster, [{ kind: "swap", characterId: "rin", emotion: "happy", },],);

    expect(roster.entries[0]?.emotion,).toBe("happy",);
    expect(resolveSpriteUrl(roster.entries[0]!,),).toBe("/api/v1/assets/happy-9/thumb",);

    const staged = assignStageSlots(roster, "rin",)[0]!;
    const el = buildStageElement(staged,);
    expect(el.dataset["characterId"],).toBe("rin",);
    expect(el.dataset["assetId"],).toBe("happy-9",);
  });

  test("unknown ids, repeated swaps, enter and exit keep their contracts", () => {
    const roster = rosterWithVariant();
    const swap = { kind: "swap", characterId: "rin", emotion: "sad", } as const;
    applyStageDirectives(roster, [
      swap,
      swap,
      { kind: "swap", characterId: "ghost", emotion: "angry", },
    ],);

    expect(roster.entries,).toHaveLength(1,);
    expect(roster.entries[0]?.emotion,).toBe("sad",);

    applyStageDirectives(roster, [{ kind: "exit", characterId: "rin", },],);
    expect(roster.entries[0]?.visible,).toBe(false,);
    applyStageDirectives(roster, [{ kind: "enter", characterId: "rin", },],);
    expect(roster.entries[0]?.visible,).toBe(true,);
    expect(roster.entries[0]?.emotion,).toBe("sad",);
  });

  test("a derived swap from a scene transition reaches the roster", () => {
    const roster = createRoster([{
      characterId: "rin",
      name: "Rin",
      avatarAssetId: "base-1",
    },],);

    const prev: SceneCastView = { cast: roster.entries, speakerId: "rin", emotion: "neutral", };
    const next: SceneCastView = { cast: roster.entries, speakerId: "rin", emotion: "happy", };

    applyStageDirectives(roster, deriveStageDirectives(prev, next,),);
    expect(roster.entries[0]?.emotion,).toBe("happy",);
  });
});
