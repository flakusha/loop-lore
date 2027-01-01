// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Bounds regression tests for GM/LLM primitive, actor, and admin schemas. */
import { describe, expect, test, } from "bun:test";
import { Value, } from "@sinclair/typebox/value";
import { ActorCreateBody, ActorIdParams, ActorUpdateBody, } from "./actors";
import {
  AdminChatUpdateBody,
  AdminModelRoleOverrideBody,
  AdminRoleUpdateBody,
  AdminSystemConfigBody,
} from "./admin";
import { ErrorResponse, GmConfigSchema, GmGuidanceSchema, } from "./primitives";

describe("GmGuidanceSchema bounds", () => {
  test("accepts bounded guidance", () => {
    expect(
      Value.Check(GmGuidanceSchema, {
        constraints: ["stay in character",],
        targetCharacter: "npc-1",
        sceneDescription: "A quiet tavern.",
        turnPriority: { "npc-1": "high", },
      },),
    ).toBe(true,);
  });

  test("rejects oversized or excessive constraints", () => {
    expect(Value.Check(GmGuidanceSchema, { constraints: ["x".repeat(501,),], turnPriority: {}, },),).toBe(
      false,
    );

    expect(
      Value.Check(GmGuidanceSchema, {
        constraints: Array.from({ length: 101, }, () => "c",),
        turnPriority: {},
      },),
    ).toBe(false,);
  });

  test("rejects oversized targetCharacter and sceneDescription", () => {
    expect(Value.Check(GmGuidanceSchema, { constraints: [], targetCharacter: "x".repeat(257,), turnPriority: {}, },),)
      .toBe(false,);

    expect(
      Value.Check(GmGuidanceSchema, { constraints: [], sceneDescription: "x".repeat(5001,), turnPriority: {}, },),
    ).toBe(false,);
  });

  test("rejects out-of-bounds turnPriority records", () => {
    const many: Record<string, "low"> = {};
    for (let i = 0; i < 201; i++) { many[`k${i}`] = "low"; }
    expect(Value.Check(GmGuidanceSchema, { constraints: [], turnPriority: many, },),).toBe(false,);
  });
});

describe("GmConfigSchema llmConfig/outputStyle bounds", () => {
  const baseLlm = {
    model: "gpt-test",
    provider: "openai",
    systemPrompt: "Be helpful.",
    temperature: 0.7,
    maxTokens: 1024,
  };

  test("accepts bounded llmConfig", () => {
    expect(Value.Check(GmConfigSchema, { llmConfig: baseLlm, },),).toBe(true,);
  });

  test("rejects out-of-bounds llmConfig values", () => {
    expect(Value.Check(GmConfigSchema, { llmConfig: { ...baseLlm, model: "m".repeat(257,), }, },),).toBe(false,);
    expect(Value.Check(GmConfigSchema, { llmConfig: { ...baseLlm, provider: "p".repeat(129,), }, },),).toBe(false,);
    expect(Value.Check(GmConfigSchema, { llmConfig: { ...baseLlm, systemPrompt: "s".repeat(20001,), }, },),).toBe(
      false,
    );

    expect(Value.Check(GmConfigSchema, { llmConfig: { ...baseLlm, temperature: 11, }, },),).toBe(false,);
    expect(Value.Check(GmConfigSchema, { llmConfig: { ...baseLlm, maxTokens: 0, }, },),).toBe(false,);
  });

  test("bounds outputStyle.customInstruction at 5000 chars", () => {
    expect(Value.Check(GmConfigSchema, { outputStyle: { customInstruction: "ok", }, },),).toBe(true,);
    expect(Value.Check(GmConfigSchema, { outputStyle: { customInstruction: "x".repeat(5001,), }, },),).toBe(false,);
  });
});

describe("GmConfigSchema actorModels / humanGM / vnTypewriterSpeed bounds", () => {
  /**
   * @param model
   * @param provider
   */
  const slot = (model = "m", provider = "p",) => ({ model, provider, });

  /**
   * Per-actor model overrides for `count` actors.
   * @param count
   */
  function perActor(count: number,): Record<string, { model: string; provider: string }> {
    return Object.fromEntries(
      Array.from({ length: count, }, (_, i,) => [`actor-${i}`, slot(),],),
    );
  }

  test("accepts actorModels at the participant and model/provider caps", () => {
    const actors = perActor(200,);
    actors["actor-0"] = slot("m".repeat(256,), "p".repeat(128,),);
    expect(Value.Check(GmConfigSchema, { actorModels: actors, },),).toBe(true,);
  });

  test("accepts the empty slot the settings modal keeps for unassigned actors", () => {
    expect(Value.Check(GmConfigSchema, { actorModels: { "actor-1": slot("", "",), }, },),).toBe(true,);
  });

  test("rejects actorModels above the participant cap", () => {
    expect(Value.Check(GmConfigSchema, { actorModels: perActor(201,), },),).toBe(false,);
  });

  test("rejects actorModels entries above the shared model/provider caps", () => {
    expect(Value.Check(GmConfigSchema, { actorModels: { a: slot("m".repeat(257,),), }, },),).toBe(false,);
    expect(Value.Check(GmConfigSchema, { actorModels: { a: slot("m", "p".repeat(129,),), }, },),).toBe(false,);
  });

  test("llmConfig and actorModels accept the same at-cap model and provider", () => {
    const { model, provider, } = slot("m".repeat(256,), "p".repeat(128,),);
    expect(
      Value.Check(GmConfigSchema, {
        llmConfig: { model, provider, systemPrompt: "", temperature: 1, maxTokens: 1, },
        actorModels: { a: { model, provider, }, },
      },),
    ).toBe(true,);
  });

  test("bounds humanGM.actorId at 256 chars", () => {
    expect(
      Value.Check(GmConfigSchema, { humanGM: { actorId: "a".repeat(256,), notifications: true, }, },),
    ).toBe(true,);

    expect(
      Value.Check(GmConfigSchema, { humanGM: { actorId: "a".repeat(257,), notifications: true, }, },),
    ).toBe(false,);
  });

  test("keeps vnTypewriterSpeed inside the settings slider range", () => {
    for (const speed of [10, 30, 120,]) {
      expect(Value.Check(GmConfigSchema, { vnTypewriterSpeed: speed, },),).toBe(true,);
    }

    for (const speed of [9, 121, -1,]) {
      expect(Value.Check(GmConfigSchema, { vnTypewriterSpeed: speed, },),).toBe(false,);
    }
  });

  test("accepts turnPriority at the participant cap", () => {
    const many: Record<string, "low"> = {};
    for (let i = 0; i < 200; i++) { many[`k${i}`] = "low"; }
    expect(Value.Check(GmGuidanceSchema, { constraints: [], turnPriority: many, },),).toBe(true,);
  });
});

describe("ActorCreateBody persisted string bounds", () => {
  const fieldCases: Array<[string, string, number]> = [
    ["description", "A tavern keeper", 5000],
    ["tags", "fantasy, mentor", 1000],
    ["personality", "Warm and curious", 2000],
    ["appearance", "Tall, dark coat", 2000],
    ["defaultOutfit", "travel-gear", 64],
    ["outfits", `[{"id":"default","name":"Default","descriptor":"d"}]`, 64 * 1024],
    ["scenario", "A quiet tavern", 5000],
    ["welcomeMessage", "Welcome, traveler", 5000],
    ["agentRole", "fixture-static-role", 128],
  ];

  for (const [field, sample, max] of fieldCases) {
    test(`${field} accepts a normal value and rejects an oversized one`, () => {
      expect(
        Value.Check(ActorCreateBody, { displayName: "Alice", [field]: sample, },),
      ).toBe(true,);

      expect(
        Value.Check(ActorCreateBody, { displayName: "Alice", [field]: "x".repeat(max + 1,), },),
      ).toBe(false,);
    });
  }
});

describe("ActorUpdateBody persisted string bounds", () => {
  const fieldCases: Array<[string, string, number]> = [
    ["description", "Updated description", 5000],
    ["personality", "Calm", 2000],
    ["appearance", "Short, blue jacket", 2000],
    ["defaultOutfit", "armor", 64],
    ["outfits", `[{"id":"armor","name":"Armor","descriptor":"Plate"}]`, 64 * 1024],
    ["welcomeMessage", "Hello again", 5000],
    ["mesExample", "<START> {{user}}: hi", 10_000],
    ["scenario", "A rainy street", 5000],
    ["postHistoryInstructions", "Stay in character", 5000],
    ["creatorNotes", "Authored for tests", 2000],
    ["creator", "Test Author", 64],
    ["characterVersion", "1.0.0", 16],
  ];

  for (const [field, sample, max] of fieldCases) {
    test(`${field} accepts a normal value and rejects an oversized one`, () => {
      expect(Value.Check(ActorUpdateBody, { [field]: sample, },),).toBe(true,);
      expect(Value.Check(ActorUpdateBody, { [field]: "x".repeat(max + 1,), },),).toBe(false,);
    });
  }
});

describe("ActorIdParams bounds", () => {
  test("accepts seeded template ids and rejects an oversized id", () => {
    expect(Value.Check(ActorIdParams, { actorId: "tpl-detective-morgan", },),).toBe(true,);
    expect(Value.Check(ActorIdParams, { actorId: "x".repeat(513,), },),).toBe(false,);
  });
});

describe("AdminRoleUpdateBody bounds", () => {
  test("accepts a known role and rejects an oversized role", () => {
    expect(Value.Check(AdminRoleUpdateBody, { role: "admin", },),).toBe(true,);
    expect(Value.Check(AdminRoleUpdateBody, { role: "x".repeat(33,), },),).toBe(false,);
  });
});

describe("AdminSystemConfigBody bounds", () => {
  const base = { key: "logging.level", value: "error", description: "Log level", };
  const fieldCases: Array<[string, string, number]> = [
    ["key", "memory_keyphrase_recall_limit", 255],
    ["value", "error", 1024 * 1024],
    ["description", "Audit log retention in days", 1000],
  ];

  for (const [field, sample, max] of fieldCases) {
    test(`${field} accepts a normal value and rejects an oversized one`, () => {
      expect(Value.Check(AdminSystemConfigBody, { ...base, [field]: sample, },),).toBe(true,);
      expect(
        Value.Check(AdminSystemConfigBody, { ...base, [field]: "x".repeat(max + 1,), },),
      ).toBe(false,);
    });
  }
});

describe("AdminModelRoleOverrideBody bounds", () => {
  test("accepts normal provider/model and rejects oversized values", () => {
    expect(
      Value.Check(AdminModelRoleOverrideBody, { provider: "openai", model: "gpt-4o-mini", },),
    ).toBe(true,);

    expect(
      Value.Check(AdminModelRoleOverrideBody, { provider: "x".repeat(129,), model: "m", },),
    ).toBe(false,);

    expect(
      Value.Check(AdminModelRoleOverrideBody, { provider: "p", model: "x".repeat(257,), },),
    ).toBe(false,);
  });
});

describe("AdminChatUpdateBody bounds", () => {
  test("accepts normal status and rejects an oversized one", () => {
    expect(Value.Check(AdminChatUpdateBody, { status: "active", },),).toBe(true,);
    expect(Value.Check(AdminChatUpdateBody, { status: "x".repeat(33,), },),).toBe(false,);
  });
});

describe("ErrorResponse guard-body envelope", () => {
  test("accepts a guard body with meta.api_version", () => {
    expect(
      Value.Check(ErrorResponse, { error: "Unauthorized", code: "UNAUTHORIZED", meta: { api_version: "1" }, },),
    ).toBe(true,);

    expect(Value.Check(ErrorResponse, { error: "Forbidden", meta: { api_version: "1" }, },),).toBe(true,);
  });

  test("still rejects a body without error", () => {
    expect(Value.Check(ErrorResponse, { code: "UNAUTHORIZED", meta: { api_version: "1" }, },),).toBe(false,);
    expect(Value.Check(ErrorResponse, {},),).toBe(false,);
  });
});