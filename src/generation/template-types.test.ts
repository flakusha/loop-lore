// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { parseTemplatePayload, } from "./template-types";

const validSection = {
  identifier: "system",
  role: "system" as const,
  content: "Hello",
  enabled: true,
  priority: 0,
};

describe("parseTemplatePayload — malformed input", () => {
  test("returns null for malformed JSON and non-object JSON values", () => {
    const invalids = ["", "{", "null", "[]", "123", '"text"', "true",];
    for (const raw of invalids) {
      expect(parseTemplatePayload(raw, "llm",), raw,).toBeNull();
      expect(parseTemplatePayload(raw, "video",), raw,).toBeNull();
    }
  });
});

describe("parseTemplatePayload — llm", () => {
  test("accepts a valid sections array and preserves extra fields", () => {
    const payload = { sections: [validSection,], extra: "kept", };
    expect(parseTemplatePayload(JSON.stringify(payload,), "llm",),).toEqual(payload,);
    expect(parseTemplatePayload('{"sections":[]}', "llm",),).toEqual({ sections: [], },);
  });

  test("rejects missing sections and invalid section shapes", () => {
    const invalids = [
      {},
      { sections: {}, },
      { sections: [null,], },
      { sections: [{ ...validSection, identifier: 1, },], },
      { sections: [{ ...validSection, role: "tool", },], },
      { sections: [{ ...validSection, content: null, },], },
      { sections: [{ ...validSection, enabled: "true", },], },
      { sections: [{ ...validSection, priority: -1, },], },
      { sections: [{ ...validSection, priority: 1.5, },], },
      { sections: [{ ...validSection, priority: "1", },], },
    ];

    for (const payload of invalids) {
      expect(parseTemplatePayload(JSON.stringify(payload,), "llm",), JSON.stringify(payload,),).toBeNull();
    }
  });
});

describe("parseTemplatePayload — image and simple modalities", () => {
  test("image requires a string templateBody", () => {
    expect(parseTemplatePayload('{"templateBody":"a wizard"}', "image",),).toEqual({
      templateBody: "a wizard",
    },);

    expect(parseTemplatePayload('{"body":"a wizard"}', "image",),).toBeNull();
    expect(parseTemplatePayload('{"templateBody":42}', "image",),).toBeNull();
  });

  test("video and audio require a string body", () => {
    for (const modality of ["video", "audio",] as const) {
      expect(parseTemplatePayload('{"body":"a scene"}', modality,),).toEqual({ body: "a scene", },);
      expect(parseTemplatePayload('{"body":""}', modality,),).toEqual({ body: "", },);
      expect(parseTemplatePayload('{"body":123}', modality,),).toBeNull();
      expect(parseTemplatePayload('{"templateBody":"wrong key"}', modality,),).toBeNull();
    }
  });
});

describe("parseTemplatePayload — workflow", () => {
  test("accepts inline graph payloads", () => {
    const payload = {
      body: { 1: { class_type: "KSampler", inputs: {}, }, },
      category: "txt2img" as const,
      parameters: [{ name: "prompt", type: "string" as const, label: "Prompt", default: "", },],
      requiredNodes: ["KSampler",],
    };

    expect(parseTemplatePayload(JSON.stringify(payload,), "workflow",),).toEqual(payload,);
  });

  test("accepts chain payloads before the graph probe", () => {
    const chain = {
      kind: "chain",
      steps: [{ templateId: "t1", params: { steps: 20, }, },],
      body: "not a graph",
      category: "txt2img" as const,
      parameters: [],
      requiredNodes: [],
    };

    expect(parseTemplatePayload(JSON.stringify(chain,), "workflow",),).toEqual(chain,);
  });

  test("rejects incomplete graphs and malformed chains", () => {
    const valid = {
      body: {},
      category: "txt2img" as const,
      parameters: [],
      requiredNodes: [],
    };

    const invalids = [
      { ...valid, body: null, },
      { ...valid, body: "graph", },
      { ...valid, category: 1, },
      { ...valid, parameters: {}, },
      { ...valid, requiredNodes: "KSampler", },
      { kind: "chain", steps: "nope", },
    ];

    for (const payload of invalids) {
      expect(parseTemplatePayload(JSON.stringify(payload,), "workflow",), JSON.stringify(payload,),).toBeNull();
    }
  });
});
