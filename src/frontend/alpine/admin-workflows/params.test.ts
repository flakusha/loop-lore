// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { exposedParameterRows, } from "./params";

describe("exposedParameterRows", () => {
  test("projects parameters with defaults, options, and scalar bindings", () => {
    const rows = exposedParameterRows({
      parameters: [
        { name: "prompt", type: "string", label: "Prompt", default: "a cat", required: true, },
        {
          name: "sampler",
          type: "select",
          label: "Sampler",
          default: "euler",
          options: [{ label: "Euler", value: "euler", }, { label: "DPM++", value: "dpmpp", },],
        },
        { name: "ckpt_name", type: "select", label: "Checkpoint", default: "sdxl.safetensors", },
      ],
      bindings: {
        bindings: [
          { kind: "scalar", parameter: "prompt", target: { node: "6", input: "text", }, },
          { kind: "scalar", parameter: "sampler", target: { classType: "KSampler", input: "sampler_name", }, },
        ],
      },
    },);

    expect(rows,).toEqual([
      { name: "prompt", type: "string", label: "Prompt", binding: "6.text", defaultText: "a cat", optionsText: "—", },
      {
        name: "sampler",
        type: "select",
        label: "Sampler",
        binding: "KSampler.sampler_name",
        defaultText: "euler",
        optionsText: "Euler, DPM++",
      },
      {
        name: "ckpt_name",
        type: "select",
        label: "Checkpoint",
        binding: "—",
        defaultText: "sdxl.safetensors",
        optionsText: "—",
      },
    ],);
  });

  test("fanout rules render their target template", () => {
    const rows = exposedParameterRows({
      parameters: [{ name: "lora", type: "string", label: "LoRA", default: "", },],
      bindings: {
        bindings: [{
          kind: "fanout",
          parameter: "lora",
          targetTemplate: { node: "10", input: "lora_name", },
          emitAs: "lora_{index}",
        },],
      },
    },);

    expect(rows[0]!.binding,).toBe("10.lora_name",);
  });

  test("missing or malformed payloads project to no rows", () => {
    expect(exposedParameterRows(null,),).toEqual([],);
    expect(exposedParameterRows({},),).toEqual([],);
    expect(exposedParameterRows({ parameters: "nope", },),).toEqual([],);
    expect(exposedParameterRows({ parameters: [{ noName: true, }, { name: "steps", default: 20, },], },),)
      .toEqual([{ name: "steps", type: "—", label: "steps", binding: "—", defaultText: "20", optionsText: "—", },],);
  });
});
