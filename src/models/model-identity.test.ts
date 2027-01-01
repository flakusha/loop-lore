// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { parseModelIdentity, parseSubjectKey, sameModel, } from "./model-identity";

describe("parseSubjectKey", () => {
  it("splits provider|model", () => {
    const parsed = parseSubjectKey("OpenRouter|Meta-Llama/Llama-3.1-8B",);
    expect(parsed.provider,).toBe("openrouter",);
    expect(parsed.model,).toBe("meta-llama/llama-3.1-8b",);
    expect(parsed.family,).toBe("openrouter",);
  });

  it("reads hf: namespace subjects", () => {
    const parsed = parseSubjectKey("hf:meta-llama/Llama-3.1-8B",);
    expect(parsed.model,).toBe("meta-llama/llama-3.1-8b",);
    expect(parsed.family,).toBe("meta-llama",);
    expect(parsed.provider,).toBeUndefined();
  });

  it("reads llmfit subjects with and without a context window", () => {
    expect(parseSubjectKey("llmfit:Qwen2.5-7B-Instruct|ctx8192",),).toMatchObject({
      model: "qwen2.5-7b-instruct",
      context: 8192,
      family: "llmfit",
    },);

    expect(parseSubjectKey("llmfit:Qwen2.5-7B-Instruct",),).toMatchObject({
      model: "qwen2.5-7b-instruct",
      family: "llmfit",
    },);
  });

  it("returns an unmatchable identity for empty keys", () => {
    const parsed = parseSubjectKey("   ",);
    expect(parsed.model,).toBe("",);
    expect(parsed.family,).toBe("",);
    expect(sameModel(parsed.model, "anything",),).toBe(false,);
  });
});

describe("parseModelIdentity", () => {
  it("round-trips a provider-qualified id", () => {
    expect(parseModelIdentity("openrouter|Org/Model-A|ctx4096",),).toEqual({
      provider: "openrouter",
      model: "org/model-a",
      full: "org/model-a",
      leaf: "model-a",
    },);
  });
});

describe("sameModel", () => {
  it("matches exact full identities", () => {
    expect(sameModel("hf:org/model-a", "org/model-a",),).toBe(true,);
  });

  it("matches a bare id to a namespaced leaf in either direction", () => {
    expect(sameModel("org/model-a", "model-a",),).toBe(true,);
    expect(sameModel("model-a", "org/model-a",),).toBe(true,);
  });

  it("does not match a different leaf", () => {
    expect(sameModel("org/model-a", "org/model-b",),).toBe(false,);
  });

  it("never matches empty strings", () => {
    expect(sameModel("", "",),).toBe(false,);
    expect(sameModel("", "model-a",),).toBe(false,);
    expect(sameModel("hf:", "hf:",),).toBe(false,);
  });
});
