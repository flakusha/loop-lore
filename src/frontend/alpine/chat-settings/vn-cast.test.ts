// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat-side VN cast staging: actor identity, emotion and a one-entry cast
 * reach the renderer; the renderer's absent-cast fallback stays intact.
 */
import { describe, expect, test, } from "bun:test";
import { msgToScene, } from "../../vn/scene-renderer/render";
import type { Message, } from "../types";
import { toVnMessage, } from "./vn";

function message(overrides: Partial<Message> = {},): Message {
  return {
    id: "m1",
    role: "assistant",
    content: "hello",
    created_at: "2024-01-01T00:00:00Z",
    ...overrides,
  } as Message;
}

describe("toVnMessage cast staging", () => {
  test("carries actor id, emotion, avatar and a one-entry cast", () => {
    const out = toVnMessage(message({
      actor_id: "actor-7",
      actor_name: "Aria",
      emotion: "happy",
      avatar_asset_id: "av-2",
    },),);

    expect(out.emotion,).toBe("happy",);
    expect(out.avatar_asset_id,).toBe("av-2",);
    expect(out.speakerId,).toBe("actor-7",);
    expect(out.cast,).toEqual([{
      characterId: "actor-7",
      name: "Aria",
      avatarAssetId: "av-2",
    },],);
  });

  test("derives the speaker from the display name without an actor id", () => {
    const out = toVnMessage(message({ actor_name: "Mira", },),);
    expect(out.speakerId,).toBe("mira",);
    expect(out.cast,).toEqual([{
      characterId: "mira",
      name: "Mira",
      avatarAssetId: undefined,
    },],);
  });

  test("narration carries no speaker and an empty cast", () => {
    const out = toVnMessage(message({ role: "tool", actor_id: "actor-7", },),);
    expect(out.role,).toBe("narration",);
    expect(out.speakerId,).toBeNull();
    expect(out.cast,).toEqual([],);
  });

  test("renderer fallback still synthesizes a cast when input has none", () => {
    expect(
      msgToScene({
        id: "m2",
        role: "assistant",
        name: "Mira",
        content: "hi",
        avatar_asset_id: "av-3",
      },).cast,
    ).toEqual([{
      characterId: "mira",
      name: "Mira",
      avatarAssetId: "av-3",
    },],);
  });
});
