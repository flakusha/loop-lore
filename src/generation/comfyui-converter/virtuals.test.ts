// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for frontend-only virtual nodes (Get/Set/PrimitiveNode).
 * Synthetic UI workflows only; the pinned-snapshot test at the end checks
 * the concrete Primitive classes against the captured fixture.
 *
 * Parallel-safety contract: every `it` owns its workflow object and
 * conversion — pure function, locally built inputs, no shared state.
 */
import { describe, expect, it, } from "bun:test";
import { type ConverterError, convertWorkflow, } from "./index";
import { loadPinnedObjectInfo, } from "./schema-authority";
import type { ObjectInfoSnapshot, UiWorkflow, } from "./types";

const SEED_SOURCE: ObjectInfoSnapshot[string] = {
  input: { required: { seed: ["INT",], }, },
  input_order: { required: ["seed",], },
};

const SNAPSHOT: ObjectInfoSnapshot = {
  SeedSource: SEED_SOURCE,
  Consumer: {
    input: { required: { seed: ["INT",], }, },
    input_order: { required: ["seed",], },
  },
  PrimitiveInt: {
    input: { required: { value: ["INT",], }, },
    input_order: { required: ["value",], },
  },
  PrimitiveFloat: {
    input: { required: { value: ["FLOAT",], }, },
    input_order: { required: ["value",], },
  },
  PrimitiveString: {
    input: { required: { value: ["STRING",], }, },
    input_order: { required: ["value",], },
  },
  PrimitiveBoolean: {
    input: { required: { value: ["BOOLEAN",], }, },
    input_order: { required: ["value",], },
  },
};

function failureOf(run: () => unknown,): ConverterError["failure"] | undefined {
  try {
    run();
  } catch (error) {
    return (error as ConverterError).failure;
  }

  return undefined;
}

describe("Get/Set rewiring", () => {
  it("rewires a GetNode consumer to the SetNode source node and slot", () => {
    const workflow: UiWorkflow = {
      nodes: [
        { id: 9, type: "SeedSource", widgets_values: [5,], },
        {
          id: 2,
          type: "SetNode",
          widgets_values: ["seedval",],
          inputs: [{ name: "*", type: "INT", link: 10, },],
          outputs: [{ name: "*", type: "INT", links: [11,], },],
        },
        {
          id: 3,
          type: "GetNode",
          widgets_values: ["seedval",],
          outputs: [{ name: "*", type: "INT", links: [12,], },],
        },
        {
          id: 1,
          type: "Consumer",
          inputs: [{ name: "seed", type: "INT", link: 12, },],
        },
      ],
      links: [
        [10, 9, 0, 2, 0, "INT",],
        [12, 3, 0, 1, 0, "INT",],
      ],
    };

    const { graph, report, } = convertWorkflow(workflow, SNAPSHOT,);
    expect(graph["1"]?.inputs["seed"],).toEqual(["9", 0,],);
    expect(graph["2"],).toBeUndefined();
    expect(graph["3"],).toBeUndefined();
    expect(report.prunedDangling,).toEqual([],);
  });

  it("chains Get -> Set -> Get back to the original source", () => {
    const workflow: UiWorkflow = {
      nodes: [
        { id: 9, type: "SeedSource", widgets_values: [5,], },
        {
          id: 2,
          type: "SetNode",
          widgets_values: ["a",],
          inputs: [{ name: "*", type: "INT", link: 10, },],
        },
        {
          id: 3,
          type: "GetNode",
          widgets_values: ["a",],
          outputs: [{ name: "*", type: "INT", links: [11,], },],
        },
        {
          id: 4,
          type: "SetNode",
          widgets_values: ["b",],
          inputs: [{ name: "*", type: "INT", link: 11, },],
        },
        {
          id: 5,
          type: "GetNode",
          widgets_values: ["b",],
          outputs: [{ name: "*", type: "INT", links: [12,], },],
        },
        {
          id: 1,
          type: "Consumer",
          inputs: [{ name: "seed", type: "INT", link: 12, },],
        },
      ],
      links: [
        [10, 9, 0, 2, 0, "INT",],
        [11, 3, 0, 4, 0, "INT",],
        [12, 5, 0, 1, 0, "INT",],
      ],
    };

    const { graph, } = convertWorkflow(workflow, SNAPSHOT,);
    expect(graph["1"]?.inputs["seed"],).toEqual(["9", 0,],);
  });

  it("resolves a Set fed by a PrimitiveNode to the converted primitive", () => {
    const workflow: UiWorkflow = {
      nodes: [
        {
          id: 9,
          type: "PrimitiveNode",
          widgets_values: [17,],
          outputs: [{ name: "INT", type: "INT", links: [10,], },],
        },
        {
          id: 2,
          type: "SetNode",
          widgets_values: ["seedval",],
          inputs: [{ name: "*", type: "INT", link: 10, },],
        },
        {
          id: 3,
          type: "GetNode",
          widgets_values: ["seedval",],
          outputs: [{ name: "*", type: "INT", links: [12,], },],
        },
        {
          id: 1,
          type: "Consumer",
          inputs: [{ name: "seed", type: "INT", link: 12, },],
        },
      ],
      links: [
        [10, 9, 0, 2, 0, "INT",],
        [12, 3, 0, 1, 0, "INT",],
      ],
    };

    const { graph, } = convertWorkflow(workflow, SNAPSHOT,);
    expect(graph["1"]?.inputs["seed"],).toEqual(["9", 0,],);
    expect(graph["9"]?.class_type,).toBe("PrimitiveInt",);
  });

  it("inlines a widget-constant Set value into Get consumers", () => {
    const workflow: UiWorkflow = {
      nodes: [
        {
          id: 2,
          type: "SetNode",
          widgets_values: ["constval", 77,],
          inputs: [{ name: "*", type: "INT", link: null, },],
        },
        {
          id: 3,
          type: "GetNode",
          widgets_values: ["constval",],
          outputs: [{ name: "*", type: "INT", links: [12,], },],
        },
        {
          id: 1,
          type: "Consumer",
          inputs: [{ name: "seed", type: "INT", link: 12, },],
        },
      ],
      links: [[12, 3, 0, 1, 0, "INT",],],
    };

    const { graph, report, } = convertWorkflow(workflow, SNAPSHOT,);
    expect(graph["1"]?.inputs["seed"],).toBe(77,);
    expect(report.prunedDangling,).toEqual([],);
  });

  it("prunes Gets of an unlinked Set carrying only a named extra widget (M2)", () => {
    const workflow: UiWorkflow = {
      nodes: [
        {
          id: 2,
          type: "SetNode",
          widgets_values: ["constval",],
          widgets_values_named: { constant: 55, },
          inputs: [{ name: "*", type: "INT", link: null, },],
        },
        {
          id: 3,
          type: "GetNode",
          widgets_values: ["constval",],
          outputs: [{ name: "*", type: "INT", links: [12,], },],
        },
        {
          id: 1,
          type: "Consumer",
          inputs: [{ name: "seed", type: "INT", link: 12, },],
        },
      ],
      links: [[12, 3, 0, 1, 0, "INT",],],
    };

    const { graph, report, } = convertWorkflow(workflow, SNAPSHOT,);
    expect(graph["1"]?.inputs["seed"],).toBeUndefined();
    expect(report.prunedDangling,).toEqual([{ node: "1", input: "seed", from: "3", },],);
  });

  it("prunes consumers of a GetNode with no matching SetNode", () => {
    const workflow: UiWorkflow = {
      nodes: [
        {
          id: 3,
          type: "GetNode",
          widgets_values: ["missing",],
          outputs: [{ name: "*", type: "INT", links: [12,], },],
        },
        {
          id: 1,
          type: "Consumer",
          inputs: [{ name: "seed", type: "INT", link: 12, },],
        },
      ],
      links: [[12, 3, 0, 1, 0, "INT",],],
    };

    const { graph, report, } = convertWorkflow(workflow, SNAPSHOT,);
    expect(graph["1"]?.inputs["seed"],).toBeUndefined();
    expect(report.prunedDangling,).toEqual([{ node: "1", input: "seed", from: "3", },],);
  });

  it("fails closed on duplicate live SetNode names in one scope", () => {
    const workflow: UiWorkflow = {
      nodes: [
        { id: 9, type: "SeedSource", widgets_values: [5,], },
        {
          id: 2,
          type: "SetNode",
          widgets_values: ["seedval",],
          inputs: [{ name: "*", type: "INT", link: 10, },],
        },
        {
          id: 4,
          type: "SetNode",
          widgets_values: ["seedval",],
          inputs: [{ name: "*", type: "INT", link: 11, },],
        },
      ],
      links: [
        [10, 9, 0, 2, 0, "INT",],
        [11, 9, 0, 4, 0, "INT",],
      ],
    };

    const failure = failureOf(() => convertWorkflow(workflow, SNAPSHOT,));
    expect(failure?.kind,).toBe("malformed-workflow",);
    expect(failure && "detail" in failure ? failure.detail : "",).toContain("seedval",);
  });

  it("drops a muted GetNode and prunes its consumers", () => {
    const workflow: UiWorkflow = {
      nodes: [
        { id: 9, type: "SeedSource", widgets_values: [5,], },
        {
          id: 2,
          type: "SetNode",
          widgets_values: ["seedval",],
          inputs: [{ name: "*", type: "INT", link: 10, },],
        },
        {
          id: 3,
          type: "GetNode",
          mode: 2,
          widgets_values: ["seedval",],
          outputs: [{ name: "*", type: "INT", links: [12,], },],
        },
        {
          id: 1,
          type: "Consumer",
          inputs: [{ name: "seed", type: "INT", link: 12, },],
        },
      ],
      links: [
        [10, 9, 0, 2, 0, "INT",],
        [12, 3, 0, 1, 0, "INT",],
      ],
    };

    const { graph, report, } = convertWorkflow(workflow, SNAPSHOT,);
    expect(report.mutedDropped,).toContain("3",);
    expect(graph["1"]?.inputs["seed"],).toBeUndefined();
    expect(report.prunedDangling,).toEqual([{ node: "1", input: "seed", from: "3", },],);
  });

  it("does not register a bypassed SetNode, so its Gets prune", () => {
    const workflow: UiWorkflow = {
      nodes: [
        { id: 9, type: "SeedSource", widgets_values: [5,], },
        {
          id: 2,
          type: "SetNode",
          mode: 4,
          widgets_values: ["seedval",],
          inputs: [{ name: "*", type: "INT", link: 10, },],
        },
        {
          id: 3,
          type: "GetNode",
          widgets_values: ["seedval",],
          outputs: [{ name: "*", type: "INT", links: [12,], },],
        },
        {
          id: 1,
          type: "Consumer",
          inputs: [{ name: "seed", type: "INT", link: 12, },],
        },
      ],
      links: [
        [10, 9, 0, 2, 0, "INT",],
        [12, 3, 0, 1, 0, "INT",],
      ],
    };

    const { graph, report, } = convertWorkflow(workflow, SNAPSHOT,);
    expect(report.bypassedDropped,).toContain("2",);
    expect(graph["1"]?.inputs["seed"],).toBeUndefined();
    expect(report.prunedDangling,).toEqual([{ node: "1", input: "seed", from: "3", },],);
  });

  it("terminates on a Get/Set cycle and prunes the consumer", () => {
    const workflow: UiWorkflow = {
      nodes: [
        {
          id: 2,
          type: "SetNode",
          widgets_values: ["a",],
          inputs: [{ name: "*", type: "INT", link: 11, },],
        },
        {
          id: 3,
          type: "GetNode",
          widgets_values: ["a",],
          outputs: [{ name: "*", type: "INT", links: [10, 12,], },],
        },
        {
          id: 4,
          type: "SetNode",
          widgets_values: ["b",],
          inputs: [{ name: "*", type: "INT", link: 10, },],
        },
        {
          id: 5,
          type: "GetNode",
          widgets_values: ["b",],
          outputs: [{ name: "*", type: "INT", links: [11,], },],
        },
        {
          id: 1,
          type: "Consumer",
          inputs: [{ name: "seed", type: "INT", link: 12, },],
        },
      ],
      links: [
        [10, 3, 0, 4, 0, "INT",],
        [11, 5, 0, 2, 0, "INT",],
        [12, 3, 0, 1, 0, "INT",],
      ],
    };

    const { graph, report, } = convertWorkflow(workflow, SNAPSHOT,);
    expect(graph["1"]?.inputs["seed"],).toBeUndefined();
    expect(report.prunedDangling,).toEqual([{ node: "1", input: "seed", from: "3", },],);
  });

  it("scopes Get/Set to their subgraph instance after flattening", () => {
    const workflow: UiWorkflow = {
      nodes: [
        { id: 10, type: "def-1", inputs: [], outputs: [], },
        {
          id: 30,
          type: "GetNode",
          widgets_values: ["v",],
          outputs: [{ name: "*", type: "INT", links: [60,], },],
        },
        {
          id: 31,
          type: "Consumer",
          inputs: [{ name: "seed", type: "INT", link: 60, },],
        },
      ],
      links: [[60, 30, 0, 31, 0, "INT",],],
      definitions: {
        subgraphs: [{
          id: "def-1",
          inputNode: { id: -10, },
          outputNode: { id: -20, },
          inputs: [],
          outputs: [],
          nodes: [
            { id: 1, type: "SeedSource", widgets_values: [5,], },
            {
              id: 2,
              type: "SetNode",
              widgets_values: ["v",],
              inputs: [{ name: "*", type: "INT", link: 50, },],
            },
            {
              id: 3,
              type: "GetNode",
              widgets_values: ["v",],
              outputs: [{ name: "*", type: "INT", links: [51,], },],
            },
            {
              id: 4,
              type: "Consumer",
              inputs: [{ name: "seed", type: "INT", link: 51, },],
            },
          ],
          links: [
            [50, 1, 0, 2, 0, "INT",],
            [51, 3, 0, 4, 0, "INT",],
          ],
        },],
      },
    };

    const { graph, report, } = convertWorkflow(workflow, SNAPSHOT,);
    expect(graph["10:4"]?.inputs["seed"],).toEqual(["10:1", 0,],);
    expect(graph["31"]?.inputs["seed"],).toBeUndefined();
    expect(report.prunedDangling,).toEqual([{ node: "31", input: "seed", from: "30", },],);
  });
});

// Chained Get/Set assertions stay inline in their test above.

describe("PrimitiveNode conversion", () => {
  it("emits concrete Primitive classes by declared output type", () => {
    const workflow: UiWorkflow = {
      nodes: [
        {
          id: 10,
          type: "PrimitiveNode",
          widgets_values: [42,],
          outputs: [{ name: "INT", type: "INT", links: [], },],
        },
        {
          id: 11,
          type: "PrimitiveNode",
          widgets_values: ["hello",],
          outputs: [{ name: "STRING", type: "STRING", links: [], },],
        },
        {
          id: 12,
          type: "PrimitiveNode",
          widgets_values: [1.5,],
          outputs: [{ name: "FLOAT", type: "FLOAT", links: [], },],
        },
        {
          id: 13,
          type: "PrimitiveNode",
          widgets_values: [true,],
          outputs: [{ name: "BOOLEAN", type: "BOOLEAN", links: [], },],
        },
      ],
      links: [],
    };

    const { graph, } = convertWorkflow(workflow, SNAPSHOT,);
    expect(graph["10"],).toMatchObject({ class_type: "PrimitiveInt", inputs: { value: 42, }, },);
    expect(graph["11"],).toMatchObject({ class_type: "PrimitiveString", inputs: { value: "hello", }, },);
    expect(graph["12"],).toMatchObject({ class_type: "PrimitiveFloat", inputs: { value: 1.5, }, },);
    expect(graph["13"],).toMatchObject({ class_type: "PrimitiveBoolean", inputs: { value: true, }, },);
  });

  it("fails closed when the declared type has no concrete class", () => {
    const workflow: UiWorkflow = {
      nodes: [{
        id: 10,
        type: "PrimitiveNode",
        widgets_values: [42,],
        outputs: [{ name: "IMAGE", type: "IMAGE", links: [], },],
      },],
      links: [],
    };

    const failure = failureOf(() => convertWorkflow(workflow, SNAPSHOT,));
    expect(failure?.kind,).toBe("unknown-class",);
  });

  it("fails closed when the snapshot lacks the concrete class", () => {
    const workflow: UiWorkflow = {
      nodes: [{
        id: 10,
        type: "PrimitiveNode",
        widgets_values: [42,],
        outputs: [{ name: "INT", type: "INT", links: [], },],
      },],
      links: [],
    };

    const failure = failureOf(() => convertWorkflow(workflow, { SeedSource: SEED_SOURCE, },));
    expect(failure?.kind,).toBe("unknown-class",);
  });
});

describe("pinned snapshot", () => {
  it("carries the concrete Primitive classes and no virtual classes", async () => {
    const pinned = await loadPinnedObjectInfo();
    expect(pinned["PrimitiveInt"],).toBeDefined();
    expect(pinned["PrimitiveFloat"],).toBeDefined();
    expect(pinned["PrimitiveString"],).toBeDefined();
    expect(pinned["PrimitiveBoolean"],).toBeDefined();
    expect(pinned["PrimitiveNode"],).toBeUndefined();
    expect(pinned["GetNode"],).toBeUndefined();
    expect(pinned["SetNode"],).toBeUndefined();

    const workflow: UiWorkflow = {
      nodes: [{
        id: 1,
        type: "PrimitiveNode",
        widgets_values: [3,],
        outputs: [{ name: "INT", type: "INT", links: [], },],
      },],
      links: [],
    };

    const { graph, } = convertWorkflow(workflow, pinned,);
    expect(graph["1"],).toMatchObject({ class_type: "PrimitiveInt", inputs: { value: 3, }, },);
  });
});
