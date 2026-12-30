// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import path from "node:path";
import { adminModels, } from "./index";
import { modelRoleHintLabels, modelRoleHints, } from "./roles";
import type { ModelInfo, } from "./types";

describe("modelRoleHints", () => {
  test("derives chat, vision, tools and contextLength from positive metadata", () => {
    const model: ModelInfo = {
      id: "llama-vision",
      raw: { kind: "llm", },
      modality: { input: ["text", "image",], output: ["text",], },
      toolCalling: true,
      contextWindow: 32768,
    };

    expect(modelRoleHints(model,),).toEqual({
      chat: true,
      vision: true,
      tools: true,
      contextLength: 32768,
    },);

    expect(modelRoleHintLabels(model,),).toEqual(["chat", "vision", "tools", "32768 ctx",],);
  });

  test("derives embeddings hint from embedding kind", () => {
    const model: ModelInfo = { id: "embed", raw: { kind: "embedding", }, };
    expect(modelRoleHints(model,),).toEqual({ embeddings: true, },);
    expect(modelRoleHintLabels(model,),).toEqual(["embeddings",],);
  });

  test("keeps input and output modality separate and ignores unknown kinds", () => {
    const imageOutput: ModelInfo = {
      id: "sd",
      raw: { kind: "sd", },
      modality: { input: ["text",], output: ["image",], },
    };

    expect(modelRoleHints(imageOutput,),).toEqual({},);
    expect(modelRoleHintLabels(imageOutput,),).toEqual([],);

    const unknown: ModelInfo = { id: "x", raw: { kind: "unknown", }, toolCalling: true, };
    expect(modelRoleHintLabels(unknown,),).toEqual(["tools",],);
  });

  test("reads honkbox raw context_length when contextWindow is absent", () => {
    const model: ModelInfo = { id: "m", raw: { kind: "llm", context_length: 8192, }, };
    expect(modelRoleHintLabels(model,),).toEqual(["chat", "8192 ctx",],);
  });

  test("degrades missing, malformed or non-positive fields to no hint without throwing", () => {
    expect(modelRoleHints(undefined,),).toEqual({},);
    expect(modelRoleHintLabels(undefined,),).toEqual([],);
    expect(modelRoleHintLabels({ id: "plain", },),).toEqual([],);

    for (const raw of [null, undefined, 42, "llm", { kind: 123, context_length: "8192", },]) {
      const model = { id: "bad", raw, } as unknown as ModelInfo;
      expect(() => modelRoleHintLabels(model,)).not.toThrow();
      expect(modelRoleHintLabels(model,),).toEqual([],);
    }

    for (const ctx of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "8192",]) {
      const model = { id: "bad-ctx", contextWindow: ctx, raw: { kind: "llm", }, } as unknown as ModelInfo;
      expect(modelRoleHints(model,),).toEqual({ chat: true, },);
    }

    const flaky = {
      id: "flaky",
      modality: { output: ["image",], },
      toolCalling: false,
    } as unknown as ModelInfo;

    expect(modelRoleHintLabels(flaky,),).toEqual([],);
  });
});

describe("admin role picker hint wiring", () => {
  test("composed admin state exposes the hint label helper", () => {
    const model: ModelInfo = { id: "m", raw: { kind: "llm", }, toolCalling: true, };
    expect(adminModels.roleHintLabels(model,),).toEqual(["chat", "tools",],);
  });

  test("picker renders hints on candidate options and selected-model badges", () => {
    const html = readFileSync(
      path.join(import.meta.dir, "../../../components/admin/models-panel.html",),
      "utf8",
    );

    expect(html,).toContain("roleHintLabels(m).join(' · ')",);
    expect(html,).toContain('x-for="hint in roleHintLabels(getSelectedModel(r.role))"',);
    expect(html,).toContain('data-testid="model-role-hint"',);
  });
});
