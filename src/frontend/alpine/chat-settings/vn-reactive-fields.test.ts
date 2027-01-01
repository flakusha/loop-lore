// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Regression coverage for the chat → VN renderer field bridge. */
import { describe, expect, test, } from "bun:test";
import type { Message, } from "../types";
import { toVnMessage, } from "./vn";

const msg = (overrides: Partial<Message> = {},): Message => ({
  id: "m1",
  role: "assistant",
  content: "hello",
  created_at: "2024-01-01T00:00:00Z",
  ...overrides,
} as Message);

describe("toVnMessage reactive fields", () => {
  test("carries emotion, avatar, actor-derived speaker and a one-entry cast", () => {
    const out = toVnMessage(msg({
      actor_id: "actor-7",
      actor_name: "Aria",
      emotion: "happy",
      avatar_asset_id: "av-happy",
    },),);

    expect(out.emotion,).toBe("happy",);
    expect(out.avatar_asset_id,).toBe("av-happy",);
    expect(out.speakerId,).toBe("actor-7",);
    expect(out.cast,).toEqual([{
      characterId: "actor-7",
      name: "Aria",
      avatarAssetId: "av-happy",
    },],);
  });

  test("derives the speaker from the role fallback without an actor id", () => {
    const out = toVnMessage(msg({ emotion: "sad", avatar_asset_id: "av-sad", },),);

    expect(out.emotion,).toBe("sad",);
    expect(out.avatar_asset_id,).toBe("av-sad",);
    expect(out.speakerId,).toBe("character",);
    expect(out.cast,).toEqual([{
      characterId: "character",
      name: "Character",
      avatarAssetId: "av-sad",
    },],);
  });
});
