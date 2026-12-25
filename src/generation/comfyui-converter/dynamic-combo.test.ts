// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Dynamic-combo (`COMFY_DYNAMICCOMBO_V3`) widget mapping.
 *
 * Synthetic shapes mirror the shipped originals: `SaveImageAdvanced.format`
 * (png/exr/avif branches), `ResizeImageMaskNode.resize_type` (branch with a
 * linked IMAGE input), and `SaveVideo.format` (nested codec/encoding
 * controllers). Ground-truth spec and UI shapes are quoted in
 * `.tmp/intercom/FIXED-p3-dynamic-combo-2026-12-20.md`.
 */
import { describe, expect, it, } from "bun:test";
import { readFileSync, } from "node:fs";
import { convertWorkflow, } from "./index";
import type { ObjectInfoSnapshot, UiNode, UiWorkflow, } from "./types";
import { mapWidgets, } from "./widgets";

const DYN_SAVE: ObjectInfoSnapshot = {
  DynSave: {
    input: {
      required: {
        images: ["IMAGE",],
        filename_prefix: ["STRING",],
        format: [
          "COMFY_DYNAMICCOMBO_V3",
          {
            options: [
              {
                key: "png",
                inputs: {
                  required: {
                    bit_depth: ["COMBO",],
                    input_color_space: ["COMBO",],
                  },
                  optional: { channels: ["COMBO",], },
                },
              },
              {
                key: "jpg",
                inputs: { required: { quality: ["INT",], }, },
              },
            ],
          },
        ],
      },
      optional: { suffix: ["STRING",], },
    },
    input_order: { required: ["images", "filename_prefix", "format",], optional: ["suffix",], },
  },
  DynResize: {
    input: {
      required: {
        input: ["IMAGE",],
        resize_type: [
          "COMFY_DYNAMICCOMBO_V3",
          {
            options: [
              {
                key: "match size",
                inputs: {
                  required: {
                    match: ["IMAGE",],
                    crop: ["COMBO",],
                  },
                },
              },
              {
                key: "scale to multiple",
                inputs: { required: { multiple: ["INT",], }, },
              },
            ],
          },
        ],
        scale_method: ["COMBO",],
      },
    },
    input_order: { required: ["input", "resize_type", "scale_method",], },
  },
  DynVideoSave: {
    input: {
      required: {
        video: ["VIDEO",],
        filename_prefix: ["STRING",],
        format: [
          "COMFY_DYNAMICCOMBO_V3",
          {
            options: [
              {
                key: "mp4",
                inputs: {
                  required: {
                    codec: [
                      "COMFY_DYNAMICCOMBO_V3",
                      {
                        options: [
                          { key: "auto", inputs: { required: {}, }, },
                          {
                            key: "h264",
                            inputs: {
                              optional: {
                                encoding: [
                                  "COMFY_DYNAMICCOMBO_V3",
                                  {
                                    options: [
                                      { key: "auto", inputs: { required: {}, }, },
                                      {
                                        key: "re-encode",
                                        inputs: { required: { crf: ["FLOAT",], }, },
                                      },
                                    ],
                                  },
                                ],
                              },
                            },
                          },
                        ],
                      },
                    ],
                  },
                },
              },
            ],
          },
        ],
      },
      optional: {
        codec: [
          "COMFY_DYNAMICCOMBO_V3",
          { options: [{ key: "auto", inputs: { required: {}, }, },], },
        ],
      },
    },
    input_order: { required: ["video", "filename_prefix", "format",], optional: ["codec",], },
  },
  DynAutogrow: {
    input: {
      required: {
        values: [
          "COMFY_AUTOGROW_V3",
          { template: { input: { optional: { value: ["FLOAT",], }, }, prefix: "value", }, },
        ],
        expression: ["STRING",],
      },
    },
    input_order: { required: ["values", "expression",], },
  },
  KSampler: {
    input: {
      required: {
        model: ["MODEL",],
        seed: ["INT",],
        steps: ["INT",],
        positive: ["CONDITIONING",],
      },
    },
    input_order: { required: ["model", "seed", "steps", "positive",], },
  },
};

function mapOne(node: UiNode,) {
  const workflow: UiWorkflow = { nodes: [node,], };
  return convertWorkflow(workflow, DYN_SAVE,);
}

describe("dynamic-combo named mapping", () => {
  it("maps the controller and selected-branch dotted inputs", () => {
    const { graph, report, } = mapOne({
      id: 1,
      type: "DynSave",
      widgets_values_named: {
        filename_prefix: "out",
        format: "png",
        "format.bit_depth": "8-bit",
        "format.input_color_space": "sRGB",
        "format.channels": "auto",
        suffix: "s",
      },
    },);

    expect(graph["1"]?.inputs,).toEqual({
      filename_prefix: "out",
      format: "png",
      "format.bit_depth": "8-bit",
      "format.input_color_space": "sRGB",
      "format.channels": "auto",
      suffix: "s",
    },);

    expect(report.unresolvedInputs,).toEqual([],);
  });

  it("drops unselected-branch keys instead of reporting them unresolved", () => {
    const { graph, report, } = mapOne({
      id: 1,
      type: "DynSave",
      widgets_values_named: {
        format: "jpg",
        "format.quality": 90,
        // Stale keys from the previously selected png branch.
        "format.bit_depth": "8-bit",
        "format.input_color_space": "sRGB",
        "format.channels": "auto",
      },
    },);

    expect(graph["1"]?.inputs,).toEqual({ format: "jpg", "format.quality": 90, },);
    expect(report.unresolvedInputs,).toEqual([],);
  });

  it("fails closed on an unknown controlling value", () => {
    const { graph, report, } = mapOne({
      id: 1,
      type: "DynSave",
      widgets_values_named: { format: "tiff", "format.quality": 90, },
    },);

    expect(graph["1"]?.inputs["format"],).toBe("tiff",);
    expect(graph["1"]?.inputs["format.quality"],).toBeUndefined();
    expect(report.unresolvedInputs,).toEqual([{ node: "1", input: "format.quality", },],);
  });

  it("maps nested dynamic-combo branches by dotted name", () => {
    const { graph, report, } = mapOne({
      id: 9,
      type: "DynVideoSave",
      widgets_values_named: {
        filename_prefix: "v",
        format: "mp4",
        "format.codec": "h264",
        "format.codec.encoding": "re-encode",
        "format.codec.encoding.crf": 18,
        codec: "auto",
      },
    },);

    expect(graph["9"]?.inputs,).toEqual({
      filename_prefix: "v",
      format: "mp4",
      "format.codec": "h264",
      "format.codec.encoding": "re-encode",
      "format.codec.encoding.crf": 18,
      codec: "auto",
    },);

    expect(report.unresolvedInputs,).toEqual([],);
  });
});

describe("dynamic-combo positional mapping", () => {
  it("expands the png branch in declaration order", () => {
    const { graph, report, } = mapOne({
      id: 1,
      type: "DynSave",
      widgets_values: ["out", "png", "8-bit", "sRGB", "auto", "s",],
    },);

    expect(graph["1"]?.inputs,).toEqual({
      filename_prefix: "out",
      format: "png",
      "format.bit_depth": "8-bit",
      "format.input_color_space": "sRGB",
      "format.channels": "auto",
      suffix: "s",
    },);

    expect(report.unresolvedInputs,).toEqual([],);
  });

  it("maps a different input set when the controlling value changes", () => {
    const { graph, report, } = mapOne({
      id: 1,
      type: "DynSave",
      widgets_values: ["out", "jpg", 90, "s",],
    },);

    expect(graph["1"]?.inputs,).toEqual({
      filename_prefix: "out",
      format: "jpg",
      "format.quality": 90,
      suffix: "s",
    },);

    expect(report.unresolvedInputs,).toEqual([],);
  });

  it("expands nested controllers positionally", () => {
    const { graph, report, } = mapOne({
      id: 9,
      type: "DynVideoSave",
      widgets_values: ["v", "mp4", "h264", "re-encode", 18, "auto",],
    },);

    expect(graph["9"]?.inputs,).toEqual({
      filename_prefix: "v",
      format: "mp4",
      "format.codec": "h264",
      "format.codec.encoding": "re-encode",
      "format.codec.encoding.crf": 18,
      codec: "auto",
    },);

    expect(report.unresolvedInputs,).toEqual([],);
  });

  it("skips linked branch inputs while keeping widget positions", () => {
    const { graph, report, } = mapOne({
      id: 3,
      type: "DynResize",
      widgets_values: ["match size", "disabled", "area",],
    },);

    expect(graph["3"]?.inputs,).toEqual({
      resize_type: "match size",
      "resize_type.crop": "disabled",
      scale_method: "area",
    },);

    expect(report.unresolvedInputs,).toEqual([],);
  });

  it("truncates instead of shifting when the controlling value is unknown", () => {
    const { graph, report, } = mapOne({
      id: 1,
      type: "DynSave",
      widgets_values: ["out", "tiff", "leftover",],
    },);

    expect(graph["1"]?.inputs,).toEqual({ filename_prefix: "out", format: "tiff", },);
    expect(report.unresolvedInputs,).toEqual([{ node: "1", input: "widgets[2]", },],);
  });

  it("truncates instead of shifting when the controller is serialize-false", () => {
    const workflow: UiWorkflow = {
      nodes: [{
        id: 1,
        type: "DynSave",
        widgets_values: ["out", "png", "8-bit", "sRGB", "auto", "s",],
      },],
    };

    const { graph, report, } = convertWorkflow(workflow, DYN_SAVE, {
      serializeFalseWidgets: { DynSave: ["format",], },
    },);

    expect(graph["1"]?.inputs,).toEqual({ filename_prefix: "out", },);
    expect(report.unresolvedInputs,).toEqual([
      { node: "1", input: "widgets[1]", },
      { node: "1", input: "widgets[2]", },
      { node: "1", input: "widgets[3]", },
      { node: "1", input: "widgets[4]", },
      { node: "1", input: "widgets[5]", },
    ],);
  });
});

describe("dynamic widget regressions", () => {
  it("keeps the KSampler seed phantom toggle aligned", () => {
    const { graph, report, } = mapOne({
      id: 4,
      type: "KSampler",
      widgets_values: [42, "fixed", 30,],
    },);

    expect(graph["4"]?.inputs,).toEqual({ seed: 42, steps: 30, },);
    expect(report.unresolvedInputs,).toEqual([],);
  });

  it("maps compound-tag pack widgets (WASPowerLoraLoader shape)", () => {
    const snapshot: ObjectInfoSnapshot = {
      DynLoraLoader: {
        input: {
          required: { model: ["MODEL",], },
          optional: {
            strength: ["FLOAT,NUMBER,ARRAY",],
            lora_1: ["COMBO,STRING",],
            lora_1_weight: ["FLOAT,NUMBER,ARRAY",],
          },
        },
        input_order: { required: ["model",], optional: ["strength", "lora_1", "lora_1_weight",], },
      },
    };

    const mapping = mapWidgets(
      {
        id: 7,
        type: "DynLoraLoader",
        widgets_values_named: { strength: 1, lora_1: "None", lora_1_weight: 1, },
      },
      "7",
      snapshot,
    );

    expect(mapping.values.get("strength",),).toBe(1,);
    expect(mapping.values.get("lora_1",),).toBe("None",);
    expect(mapping.values.get("lora_1_weight",),).toBe(1,);
    expect(mapping.unresolved,).toEqual([],);
  });

  it("leaves autogrow widget values fail-closed unresolved", () => {
    const mapping = mapWidgets(
      {
        id: 5,
        type: "DynAutogrow",
        widgets_values_named: { expression: "a + 1", "values.value_1": 2, },
      },
      "5",
      DYN_SAVE,
    );

    expect(mapping.values.get("expression",),).toBe("a + 1",);
    expect(mapping.unresolved,).toEqual([{ node: "5", input: "values.value_1", },],);
  });
});

describe("real-class integration", () => {
  it("converts sdxl-wf.json format.* under the pinned snapshot", () => {
    const snapshot = JSON.parse(
      readFileSync(`${import.meta.dir}/fixtures/object-info.json`, "utf8",),
    ) as ObjectInfoSnapshot;

    const workflow = JSON.parse(
      readFileSync(`${import.meta.dir}/../../../configs/workflows/originals/sdxl-wf.json`, "utf8",),
    ) as UiWorkflow;

    const { graph, report, } = convertWorkflow(workflow, snapshot,);

    expect(graph["1"]?.inputs["format"],).toBe("png",);
    expect(graph["1"]?.inputs["format.bit_depth"],).toBe("8-bit",);
    expect(graph["1"]?.inputs["format.input_color_space"],).toBe("sRGB",);
    expect(graph["1"]?.inputs["format.channels"],).toBe("auto",);
    expect(report.unresolvedInputs.filter((entry,) => entry.input.startsWith("format",)),).toEqual([],);
  });
});
