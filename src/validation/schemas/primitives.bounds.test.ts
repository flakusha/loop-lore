// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Bounds regression tests for GM/LLM primitive schemas. */
import { describe, expect, test, } from "bun:test";
import { Value, } from "@sinclair/typebox/value";
import { GmConfigSchema, GmGuidanceSchema, } from "./primitives";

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