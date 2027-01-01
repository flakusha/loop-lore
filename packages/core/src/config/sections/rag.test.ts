// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * RAG config section tests: RagSection defaults/overrides, the ragMeta
 * metadata contract, and validation rejections. Pure — no DB, no env.
 */
import { describe, expect, test, } from "bun:test";
import { createConfigSchema, } from "../schema-class";
import { jsonSchema, } from "../schema-class/json-schema";
import { validate, } from "../schema-class/validate";
import type { Config, } from "../schema/config";
import { RAG_DEFAULTS, ragMeta, RagSection, resolveRagConfig, } from "./rag";

describe("RagSection", () => {
  test("defaults hold and equal RAG_DEFAULTS when constructed without overrides", () => {
    expect({ ...new RagSection(), },).toEqual(RAG_DEFAULTS,);
  });

  test("constructor overrides merge over the defaults", () => {
    const section = new RagSection({ topK: 3, enabled: false, },);
    expect(section.topK,).toBe(3,);
    expect(section.enabled,).toBe(false,);
    expect(section.maxTokens,).toBe(RAG_DEFAULTS.maxTokens,);
  });

  test("defaults are valid against the config validator", () => {
    const config = createConfigSchema().defaults;
    expect(() => validate(config,)).not.toThrow();
  });

  test("resolveRagConfig(undefined) yields every default", () => {
    expect(resolveRagConfig(undefined,),).toEqual(RAG_DEFAULTS,);
  });

  test("resolveRagConfig fills only the missing knobs", () => {
    expect(resolveRagConfig({ topK: 12, },),).toEqual({ ...RAG_DEFAULTS, topK: 12, },);
  });
});

describe("ragMeta", () => {
  test("documents exactly the RAG_DEFAULTS keys — no key missing, no extra", () => {
    expect(Object.keys(ragMeta.properties,),).toEqual(Object.keys(RAG_DEFAULTS,),);
  });

  test("every documented key parses: each property default equals the RAG_DEFAULTS value", () => {
    for (const [key, value,] of Object.entries(RAG_DEFAULTS,)) {
      const prop = ragMeta.properties[key as keyof typeof RAG_DEFAULTS];
      expect(prop,).toBeDefined();
      expect(prop.default,).toBe(value,);
    }
  });

  test("required keys are a subset of the documented properties", () => {
    for (const key of ragMeta.required) {
      expect(ragMeta.properties[key as keyof typeof RAG_DEFAULTS],).toBeDefined();
    }
  });

  test("numeric bounds match the validator's contract", () => {
    expect(ragMeta.properties.topK.minimum,).toBe(1,);
    expect(ragMeta.properties.minScore.minimum,).toBe(0,);
    expect(ragMeta.properties.minScore.maximum,).toBe(1,);
    expect(ragMeta.properties.overlapChars.minimum,).toBe(0,);
    expect(ragMeta.properties.lexicalWeight.minimum,).toBe(0,);
    expect(ragMeta.properties.vectorWeight.minimum,).toBe(0,);
  });

  test("the whole-config JSON schema exposes the rag section", () => {
    const props = jsonSchema().properties as Record<string, unknown>;
    expect(props.rag,).toEqual(ragMeta,);
  });
});

describe("rag section validation", () => {
  /** A fresh config with one rag knob mutated. */
  function ragConfig(overrides: Partial<typeof RAG_DEFAULTS>,): Config {
    const config = createConfigSchema();
    Object.assign(config.rag, overrides,);
    return config;
  }

  test("positive-integer knobs reject 0 and non-integers with the section error", () => {
    expect(() => validate(ragConfig({ topK: 0, },),)).toThrow("Invalid rag.topK: 0. Must be a positive integer",);
    expect(() => validate(ragConfig({ retrieveTimeoutMs: 1.5, },),))
      .toThrow("Invalid rag.retrieveTimeoutMs: 1.5. Must be a positive integer",);

    expect(() => validate(ragConfig({ queryPerMin: 0, },),))
      .toThrow("Invalid rag.queryPerMin: 0. Must be a positive integer",);
  });

  test("minScore is bounded to 0-1", () => {
    expect(() => validate(ragConfig({ minScore: 1, },),)).not.toThrow();
    expect(() => validate(ragConfig({ minScore: 1.5, },),))
      .toThrow("Invalid rag.minScore: 1.5. Must be 0-1",);
  });

  test("overlapChars may be 0 but not negative", () => {
    expect(() => validate(ragConfig({ overlapChars: 0, },),)).not.toThrow();
    expect(() => validate(ragConfig({ overlapChars: -1, },),))
      .toThrow("Invalid rag.overlapChars: -1. Must be a non-negative integer",);
  });

  test("fusion weights may be 0 but not negative", () => {
    expect(() => validate(ragConfig({ lexicalWeight: 0, vectorWeight: 0, },),)).not.toThrow();
    expect(() => validate(ragConfig({ lexicalWeight: -0.1, },),))
      .toThrow("Invalid rag.lexicalWeight: -0.1. Must be a non-negative number",);

    expect(() => validate(ragConfig({ vectorWeight: -1, },),))
      .toThrow("Invalid rag.vectorWeight: -1. Must be a non-negative number",);
  });
});
