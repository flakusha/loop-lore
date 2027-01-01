// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Probe residuals (P4P5 review L1 + DaSiWa matcher): the empty-COMBO
 * check widened beyond bound inputs, and the `DaSiWaH3ClipAssemble`
 * video matcher. Sibling of `probe.test.ts` — kept separate so the
 * original suite stays untouched.
 *
 * Resource contract: pure in-memory graphs and snapshots, no sockets,
 * no filesystem, no DB. Every test passes alone, in any order.
 */
import { describe, expect, it, } from "bun:test";
import type { TemplateParameter, } from "../../image-edit/types";
import type { ApiGraph, ObjectInfoSnapshot, } from "../comfyui-converter/types";
import { runAcceptanceProbe, } from "./probe";
import type { DeriveResult, } from "./types";

function loaderOptions(spec: readonly unknown[],): {
  graph: ApiGraph;
  snapshot: ObjectInfoSnapshot;
} {
  const graph: ApiGraph = {
    "1": { class_type: "ControlNetLoader", inputs: { control_net_name: "model.safetensors", }, },
    "2": { class_type: "SaveImage", inputs: { images: ["1", 0,], }, },
  };

  const snapshot: ObjectInfoSnapshot = {
    ControlNetLoader: {
      input: { required: { control_net_name: spec, }, },
      input_order: { required: ["control_net_name",], },
    },
    SaveImage: {
      input: { required: { images: ["IMAGE",], }, },
      input_order: { required: ["images",], },
    },
  };

  return { graph, snapshot, };
}

const NO_PARAMS: DeriveResult = { parameters: [], overrides: new Map(), };

describe("probe L1 widening: unbound combo widgets", () => {
  it("fails an unbound literal widget on an empty-combo class, named once", () => {
    const { graph, snapshot, } = loaderOptions([[],],);
    const result = runAcceptanceProbe({
      workflowId: "widened",
      graph,
      derived: NO_PARAMS,
      snapshot,
      expectedOutputKind: "image",
    },);

    expect(result.ok,).toBe(false,);
    expect(result.errors,).toEqual(["empty-combo: 1.control_net_name (ControlNetLoader)",],);
  });

  it("dedupe: a bound empty-combo input is reported exactly once", () => {
    const { graph, snapshot, } = loaderOptions([[],],);
    const parameter: TemplateParameter = {
      name: "control_net_name",
      type: "string",
      label: "control_net_name",
      default: "model.safetensors",
    };

    const derived: DeriveResult = {
      parameters: [parameter,],
      overrides: new Map([["1", { control_net_name: "{{control_net_name}}", },],],),
    };

    const result = runAcceptanceProbe({
      workflowId: "deduped",
      graph,
      derived,
      snapshot,
      expectedOutputKind: "image",
    },);

    expect(result.errors.filter((error,) => error.startsWith("empty-combo",)),).toHaveLength(1,);
  });

  it('never fires on a bare ["COMBO"] tag (options unknown, not empty)', () => {
    const { graph, snapshot, } = loaderOptions(["COMBO",],);
    const result = runAcceptanceProbe({
      workflowId: "bare-tag",
      graph,
      derived: NO_PARAMS,
      snapshot,
      expectedOutputKind: "image",
    },);

    expect(result.ok,).toBe(true,);
    expect(result.errors,).toEqual([],);
  });

  it("membership stays bound-only: unbound literal outside a populated list passes", () => {
    const { graph, snapshot, } = loaderOptions([["other.safetensors",],],);
    const result = runAcceptanceProbe({
      workflowId: "unbound-literal",
      graph,
      derived: NO_PARAMS,
      snapshot,
      expectedOutputKind: "image",
    },);

    expect(result.errors.some((error,) => error.includes("combo-not-in-options",)),).toBe(false,);
    expect(result.ok,).toBe(true,);
  });

  it("placeholder values never membership-fail (unresolved reported instead)", () => {
    const { graph, snapshot, } = loaderOptions([["model.safetensors",],],);
    const withPlaceholder: ApiGraph = {
      ...graph,
      "1": { class_type: "ControlNetLoader", inputs: { control_net_name: "{{control_net_name}}", }, },
    };

    const result = runAcceptanceProbe({
      workflowId: "placeholder",
      graph: withPlaceholder,
      derived: NO_PARAMS,
      snapshot,
      expectedOutputKind: "image",
    },);

    expect(result.errors.some((error,) => error.includes("unresolved placeholders",)),).toBe(true,);
    expect(result.errors.some((error,) => error.includes("combo-not-in-options",)),).toBe(false,);
    expect(result.errors.some((error,) => error.includes("empty-combo",)),).toBe(false,);
  });
});

describe("probe DaSiWaH3ClipAssemble video matcher", () => {
  it("an assemble-only video graph probes green on output kind", () => {
    const graph: ApiGraph = {
      "1": { class_type: "DaSiWaH3ClipAssemble", inputs: { filename_prefix: "out", }, },
    };

    const snapshot: ObjectInfoSnapshot = {
      DaSiWaH3ClipAssemble: {
        input: { required: { filename_prefix: ["STRING",], }, },
        input_order: { required: ["filename_prefix",], },
      },
    };

    const result = runAcceptanceProbe({
      workflowId: "assemble-only",
      graph,
      derived: NO_PARAMS,
      snapshot,
      expectedOutputKind: "video",
    },);

    expect(result.errors.some((error,) => error.includes("wrong output kind",)),).toBe(false,);
    expect(result.ok,).toBe(true,);
  });
});

describe("probe L3: dotted dynamic-branch inputs", () => {
  function dynamicGraph(controller: string,): { graph: ApiGraph; snapshot: ObjectInfoSnapshot } {
    const graph: ApiGraph = {
      "1": {
        class_type: "DynSaver",
        inputs: { format: controller, "format.branchinput": "literal.safetensors", },
      },
      "2": { class_type: "SaveImage", inputs: { images: ["1", 0,], }, },
    };

    const snapshot: ObjectInfoSnapshot = {
      DynSaver: {
        input: {
          required: {
            format: ["COMFY_DYNAMICCOMBO_V3", {
              options: [
                { key: "png", inputs: { required: { branchinput: [[],], }, }, },
                { key: "jpg", inputs: { required: { branchinput: [["x.safetensors",],], }, }, },
              ],
            },],
          },
        },
        input_order: { required: ["format",], },
      },
      SaveImage: {
        input: { required: { images: ["IMAGE",], }, },
        input_order: { required: ["images",], },
      },
    };

    return { graph, snapshot, };
  }

  it("fires empty-combo for a selected branch input with no options", () => {
    const { graph, snapshot, } = dynamicGraph("png",);
    const result = runAcceptanceProbe({
      workflowId: "dyn-empty",
      graph,
      derived: NO_PARAMS,
      snapshot,
      expectedOutputKind: "image",
    },);

    expect(result.errors,).toContain("empty-combo: 1.format.branchinput (DynSaver)",);
  });

  it("skips when the selected branch options are populated", () => {
    const { graph, snapshot, } = dynamicGraph("jpg",);
    const result = runAcceptanceProbe({
      workflowId: "dyn-populated",
      graph,
      derived: NO_PARAMS,
      snapshot,
      expectedOutputKind: "image",
    },);

    expect(result.errors.some((error,) => error.includes("empty-combo",)),).toBe(false,);
    expect(result.ok,).toBe(true,);
  });

  it("skips on an unknown controller value instead of guessing", () => {
    const { graph, snapshot, } = dynamicGraph("{{format}}",);
    const result = runAcceptanceProbe({
      workflowId: "dyn-unknown",
      graph,
      derived: NO_PARAMS,
      snapshot,
      expectedOutputKind: "image",
    },);

    expect(result.errors.some((error,) => error.includes("empty-combo",)),).toBe(false,);
  });
});
