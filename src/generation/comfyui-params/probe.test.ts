// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Stubbed acceptance probe: v-0010 fixture round-trip plus uncertain edges.
 *
 * The fixture carries no `[p]` marks, so the test marks the Settings
 * subgraph instance in memory — the fixture file is never written. The
 * v-0010 family emits video through DaSiWa publish/combine nodes.
 *
 * Resource contract: each test owns only its own in-memory copies (the
 * loaded fixture is re-parsed and re-derived per test; tampered graphs are
 * shallow copies). Shared state is the committed fixture files plus the
 * snapshot, read-only. No sockets, no tmp files, no DB — every test passes
 * alone, in any order, and under the default parallel runner.
 */
import { describe, expect, it, } from "bun:test";
import { readFileSync, } from "node:fs";
import type { TemplateParameter, } from "../../image-edit/types";
import { convertWorkflow, } from "../comfyui-converter/index";
import type { ApiGraph, ObjectInfoSnapshot, UiWorkflow, } from "../comfyui-converter/types";
import { deriveParameters, } from "./derive";
import { ParameterDerivationError, } from "./errors";
import { type ProbeOptions, runAcceptanceProbe, } from "./probe";
import type { DeriveResult, } from "./types";

const DIR = "src/generation/comfyui-converter/fixtures";

function load(name: string,): unknown {
  return JSON.parse(readFileSync(`${DIR}/${name}`, "utf8",),);
}

function derivedFixture(): { graph: ApiGraph; derived: DeriveResult; snapshot: ObjectInfoSnapshot } {
  const raw = load("v-0010-dasiwa-minimax.json",) as UiWorkflow;
  const workflow: UiWorkflow = {
    ...raw,
    nodes: (raw.nodes ?? []).map((node,) => node.id === 1512 ? { ...node, title: "[p] Settings", } : node),
  };

  const snapshot = load("object-info.json",) as ObjectInfoSnapshot;
  const graph = convertWorkflow(workflow, snapshot,).graph;
  const derived = deriveParameters({ workflow, converted: graph, workflowId: "v-0010", snapshot, },);
  return { graph, derived, snapshot, };
}

function optionsOf(
  partial: Partial<ProbeOptions> & Pick<ProbeOptions, "graph" | "derived" | "snapshot">,
): ProbeOptions {
  return { workflowId: "v-0010", expectedOutputKind: "video", ...partial, };
}

function comboOptions(spec: readonly unknown[], parameter: TemplateParameter,): ProbeOptions {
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

  const derived: DeriveResult = {
    parameters: [parameter,],
    overrides: new Map([["1", { control_net_name: `{{${parameter.name}}}`, },],],),
  };

  return optionsOf({ graph, derived, snapshot, expectedOutputKind: "image", },);
}

describe("runAcceptanceProbe", () => {
  it("passes the v-0010 derived row end-to-end", () => {
    const { graph, derived, snapshot, } = derivedFixture();
    expect(derived.parameters.length,).toBeGreaterThan(0,);
    const result = runAcceptanceProbe(optionsOf({ graph, derived, snapshot, },),);
    expect(result.errors,).toEqual([],);
    expect(result.ok,).toBe(true,);
    expect(result.bindings,).toBeGreaterThanOrEqual(result.parameters,);
  });

  it("throws on a derived parameter with no binding", () => {
    const { graph, derived, snapshot, } = derivedFixture();
    const extra: TemplateParameter = { name: "ghost", type: "string", label: "Ghost", default: "", };
    const result = { parameters: [...derived.parameters, extra,], overrides: derived.overrides, };
    expect(() => runAcceptanceProbe(optionsOf({ graph, derived: result, snapshot, },),))
      .toThrow(ParameterDerivationError,);
  });

  it("fails on a missing node class", () => {
    const { graph, derived, snapshot, } = derivedFixture();
    const [id, node,] = Object.entries(graph,)[0]!;
    const tampered = { ...graph, [id]: { ...node, class_type: "NoSuchNode", }, };
    const result = runAcceptanceProbe(optionsOf({ graph: tampered, derived, snapshot, },),);
    expect(result.ok,).toBe(false,);
    expect(result.errors.some((error,) => error.includes("missing node classes",)),).toBe(true,);
  });

  it("fails on a dangling link", () => {
    const { graph, derived, snapshot, } = derivedFixture();
    const [id, node,] = Object.entries(graph,).find(([, candidate,],) =>
      Object.values(candidate.inputs,).some((value,) => Array.isArray(value,))
    )!;

    const [input, value,] = Object.entries(node.inputs,).find(([, candidate,],) => Array.isArray(candidate,))!;
    const tampered = {
      ...graph,
      [id]: { ...node, inputs: { ...node.inputs, [input]: ["gone", (value as unknown[])[1],], }, },
    };

    const result = runAcceptanceProbe(optionsOf({ graph: tampered, derived, snapshot, },),);
    expect(result.ok,).toBe(false,);
    expect(result.errors.some((error,) => error.includes("dangling links",)),).toBe(true,);
  });

  it("fails on the wrong output kind", () => {
    const { graph, derived, snapshot, } = derivedFixture();
    const result = runAcceptanceProbe(optionsOf({ graph, derived, snapshot, expectedOutputKind: "audio", },),);
    expect(result.ok,).toBe(false,);
    expect(result.errors.some((error,) => error.includes("wrong output kind",)),).toBe(true,);
  });

  it("fails on a placeholder no parameter resolves", () => {
    const { graph, derived, snapshot, } = derivedFixture();
    const [id, node,] = Object.entries(graph,)[0]!;
    const [input, value,] = Object.entries(node.inputs,).find(([, candidate,],) => typeof candidate === "string") ??
      ["probe_note", "plain",];

    const tampered = {
      ...graph,
      [id]: { ...node, inputs: { ...node.inputs, [input]: `${String(value,)} {{ghost}}`, }, },
    };

    const result = runAcceptanceProbe(optionsOf({ graph: tampered, derived, snapshot, },),);
    expect(result.ok,).toBe(false,);
    expect(result.errors.some((error,) => error.includes("unresolved placeholders",) && error.includes("ghost",)),)
      .toBe(true,);
  });

  it("reports a prototype-chain output kind instead of throwing", () => {
    const { graph, derived, snapshot, } = derivedFixture();
    const result = runAcceptanceProbe(optionsOf({ graph, derived, snapshot, expectedOutputKind: "__proto__", },),);
    expect(result.ok,).toBe(false,);
    expect(result.errors.some((error,) => error.includes("wrong output kind",)),).toBe(true,);
  });

  it("flags a prototype-chain class name as missing", () => {
    const { graph, derived, snapshot, } = derivedFixture();
    const [id, node,] = Object.entries(graph,)[0]!;
    const tampered = { ...graph, [id]: { ...node, class_type: "toString", }, };
    const result = runAcceptanceProbe(optionsOf({ graph: tampered, derived, snapshot, },),);
    expect(result.ok,).toBe(false,);
    expect(result.errors.some((error,) => error.includes("missing node classes",) && error.includes("toString",)),)
      .toBe(true,);
  });

  it("fails a bound empty-combo input, naming node.input and class", () => {
    const parameter: TemplateParameter = {
      name: "control_net_name",
      type: "string",
      label: "control_net_name",
      default: "model.safetensors",
    };

    const result = runAcceptanceProbe(comboOptions([[],], parameter,),);
    expect(result.ok,).toBe(false,);
    expect(result.errors.some((error,) =>
      error.includes("empty-combo",) &&
      error.includes("1.control_net_name",) && error.includes("ControlNetLoader",)
    ),).toBe(true,);

    const withOpts = runAcceptanceProbe(comboOptions([[], { tooltip: "no models installed", },], parameter,),);
    expect(withOpts.ok,).toBe(false,);
    expect(withOpts.errors.some((error,) => error.includes("empty-combo",)),).toBe(true,);
  });

  it("does not fail a bare-tag combo (options unknown, not empty)", () => {
    const parameter: TemplateParameter = {
      name: "control_net_name",
      type: "string",
      label: "control_net_name",
      default: "model.safetensors",
    };

    const result = runAcceptanceProbe(comboOptions(["COMBO",], parameter,),);
    expect(result.ok,).toBe(true,);
    expect(result.errors,).toEqual([],);
  });

  it("passes a select bound value present in a populated combo list", () => {
    const parameter: TemplateParameter = {
      name: "control_net_name",
      type: "select",
      label: "control_net_name",
      default: "model.safetensors",
      options: [{ label: "model.safetensors", value: "model.safetensors", }, {
        label: "other.safetensors",
        value: "other.safetensors",
      },],
    };

    const result = runAcceptanceProbe(
      comboOptions([["model.safetensors", "other.safetensors",],], parameter,),
    );

    expect(result.ok,).toBe(true,);
    expect(result.errors,).toEqual([],);
  });

  it("fails a select bound value outside a populated combo list", () => {
    const parameter: TemplateParameter = {
      name: "control_net_name",
      type: "select",
      label: "control_net_name",
      default: "missing.safetensors",
      options: [{ label: "model.safetensors", value: "model.safetensors", },],
    };

    const result = runAcceptanceProbe(
      comboOptions([["model.safetensors",],], parameter,),
    );

    expect(result.ok,).toBe(false,);
    expect(result.errors.some((error,) =>
      error.includes("combo-not-in-options",) &&
      error.includes("1.control_net_name",) && error.includes("missing.safetensors",)
    ),).toBe(true,);
  });

  it("reads the COMBO spec form with an explicit option list", () => {
    const listed = (defaultValue: string,): TemplateParameter => ({
      name: "control_net_name",
      type: "select",
      label: "control_net_name",
      default: defaultValue,
      options: [{ label: "model.safetensors", value: "model.safetensors", },],
    });

    const passing = runAcceptanceProbe(
      comboOptions(["COMBO", ["model.safetensors",],], listed("model.safetensors",),),
    );

    expect(passing.ok,).toBe(true,);
    expect(passing.errors,).toEqual([],);

    const failing = runAcceptanceProbe(
      comboOptions(["COMBO", ["model.safetensors",],], listed("missing.safetensors",),),
    );

    expect(failing.ok,).toBe(false,);
    expect(
      failing.errors.some((error,) => error.includes("combo-not-in-options",) && error.includes("1.control_net_name",)),
    ).toBe(true,);
  });
});
