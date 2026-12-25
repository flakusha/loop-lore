// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Bounds regression tests for the wardrobe request schemas. */
import { Value, } from "@sinclair/typebox/value";
import { describe, expect, test, } from "bun:test";
import {
  ChatOutfitOverrideBody,
  LocationOutfitBindingsBody,
  OutfitGenerateBody,
  OutfitGenerateSingleBody,
  OutfitResolveBody,
  WardrobeActorParams,
  WardrobeBindBody,
  WardrobeBindingParams,
  WardrobeChatParams,
  WardrobeItemCreateBody,
  WardrobeItemParams,
  WardrobeItemUpdateBody,
} from "./wardrobe";

const S64 = "x".repeat(64,);
const S65 = "x".repeat(65,);
const S2000 = "x".repeat(2_000,);
const S2001 = "x".repeat(2_001,);

describe("WardrobeItemCreateBody / UpdateBody bounds", () => {
  test("accepts normal and at-cap item fields", () => {
    expect(
      Value.Check(WardrobeItemCreateBody, {
        name: S64,
        descriptor: S2000,
        tags: [S64,],
        world_id: S64,
      },),
    ).toBe(true,);

    expect(Value.Check(WardrobeItemUpdateBody, { name: "Armor", },),).toBe(true,);
  });

  test("rejects oversized name, descriptor, tag and world_id", () => {
    expect(Value.Check(WardrobeItemCreateBody, { name: S65, },),).toBe(false,);
    expect(Value.Check(WardrobeItemUpdateBody, { name: S65, },),).toBe(false,);
    expect(Value.Check(WardrobeItemCreateBody, { name: "Armor", descriptor: S2001, },),).toBe(false,);
    expect(Value.Check(WardrobeItemCreateBody, { name: "Armor", tags: [S65,], },),).toBe(false,);
    expect(Value.Check(WardrobeItemCreateBody, { name: "Armor", world_id: S65, },),).toBe(false,);
  });
});

describe("WardrobeBindBody bounds", () => {
  test("accepts normal and at-cap item_instance_id", () => {
    expect(Value.Check(WardrobeBindBody, { item_instance_id: S64, },),).toBe(true,);
  });

  test("rejects oversized item_instance_id", () => {
    expect(Value.Check(WardrobeBindBody, { item_instance_id: S65, },),).toBe(false,);
  });
});

describe("ChatOutfitOverrideBody bounds", () => {
  test("accepts normal bounds and null outfit_id", () => {
    expect(Value.Check(ChatOutfitOverrideBody, { actor_id: "actor-1", outfit_id: S64, },),).toBe(true,);
    expect(Value.Check(ChatOutfitOverrideBody, { actor_id: "actor-1", outfit_id: null, },),).toBe(true,);
  });

  test("rejects oversized actor_id and outfit_id", () => {
    expect(Value.Check(ChatOutfitOverrideBody, { actor_id: S65, outfit_id: null, },),).toBe(false,);
    expect(Value.Check(ChatOutfitOverrideBody, { actor_id: "actor-1", outfit_id: S65, },),).toBe(false,);
  });
});

describe("LocationOutfitBindingsBody bounds", () => {
  test("accepts normal and at-cap binding values", () => {
    expect(Value.Check(LocationOutfitBindingsBody, { bindings: { "loc-1": S64, }, },),).toBe(true,);
  });

  test("rejects oversized binding values", () => {
    expect(Value.Check(LocationOutfitBindingsBody, { bindings: { "loc-1": S65, }, },),).toBe(false,);
  });
});

describe("OutfitGenerateBody / OutfitGenerateSingleBody bounds", () => {
  test("accepts normal and at-cap generation fields", () => {
    expect(
      Value.Check(OutfitGenerateBody, {
        base_avatar_id: S64,
        emotions: ["happy",],
        prompt_prefix: S2000,
        negative_prompt: S2000,
      },),
    ).toBe(true,);

    expect(
      Value.Check(OutfitGenerateSingleBody, { base_avatar_id: "a1", emotion: S64, },),
    ).toBe(true,);
  });

  test("rejects oversized base_avatar_id, emotions, emotion and prompts", () => {
    expect(Value.Check(OutfitGenerateBody, { base_avatar_id: S65, },),).toBe(false,);
    expect(Value.Check(OutfitGenerateBody, { base_avatar_id: "a1", emotions: [S65,], },),).toBe(false,);
    expect(Value.Check(OutfitGenerateBody, { base_avatar_id: "a1", prompt_prefix: S2001, },),).toBe(false,);
    expect(Value.Check(OutfitGenerateBody, { base_avatar_id: "a1", negative_prompt: S2001, },),).toBe(false,);
    expect(Value.Check(OutfitGenerateSingleBody, { base_avatar_id: S65, emotion: "happy", },),).toBe(false,);
    expect(Value.Check(OutfitGenerateSingleBody, { base_avatar_id: "a1", emotion: S65, },),).toBe(false,);
  });
});

describe("OutfitResolveBody bounds", () => {
  const bounded = [
    "emotion",
    "mood",
    "action",
    "location",
    "time",
    "outfit",
    "worldId",
    "chatId",
    "locationId",
    "outfitId",
  ] as const;

  test("accepts normal-length values and null outfitId", () => {
    expect(
      Value.Check(OutfitResolveBody, {
        emotion: "happy",
        mood: "calm",
        action: "walk",
        location: "tavern",
        time: "night",
        outfit: "court",
        worldId: "world-1",
        chatId: "chat-1",
        locationId: "loc-1",
        outfitId: "outfit-1",
      },),
    ).toBe(true,);

    expect(Value.Check(OutfitResolveBody, { outfitId: null, },),).toBe(true,);
  });

  test("rejects oversized values for every resolve field", () => {
    for (const field of bounded) {
      expect(Value.Check(OutfitResolveBody, { [field]: S65, },),).toBe(false,);
    }
  });
});

describe("wardrobe params bounds", () => {
  test("accepts normal params", () => {
    expect(Value.Check(WardrobeItemParams, { actorId: "a1", itemId: "o1", },),).toBe(true,);
    expect(Value.Check(WardrobeBindingParams, { actorId: "a1", itemId: "o1", bindingId: "b1", },),).toBe(true,);
    expect(Value.Check(WardrobeChatParams, { id: "c1", },),).toBe(true,);
    expect(Value.Check(WardrobeActorParams, { actorId: "a1", },),).toBe(true,);
  });

  test("rejects oversized params", () => {
    expect(Value.Check(WardrobeItemParams, { actorId: S65, itemId: "o1", },),).toBe(false,);
    expect(Value.Check(WardrobeItemParams, { actorId: "a1", itemId: S65, },),).toBe(false,);
    expect(Value.Check(WardrobeBindingParams, { actorId: "a1", itemId: "o1", bindingId: S65, },),).toBe(false,);
    expect(Value.Check(WardrobeChatParams, { id: S65, },),).toBe(false,);
    expect(Value.Check(WardrobeActorParams, { actorId: S65, },),).toBe(false,);
  });
});
