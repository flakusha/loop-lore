// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-node wiring (`wireNode`/`wireReport`): widget → promoted → link
 * precedence, id/slot preservation, dangling-link pruning, bypass
 * rewiring (multi-hop, cycles, terminal-sink fail-closed), and the
 * assemble-the-report tail. Unknown classes fail closed at the
 * `convertWorkflow` entry (asserted at the bottom).
 *
 * All fixtures are inline FlatNode/FlatLink shapes — the shapes
 * `flattenWorkflow` produces — so each test owns its LiveSet/state and
 * no state is shared between tests.
 */
import { describe, expect, it, } from "bun:test";
import type { FlatNode, } from "./flatten";
import { convertWorkflow, } from "./index";
import type { FlatLink, } from "./links";
import { ConverterError, } from "./types";
import type { ObjectInfoSnapshot, UiNode, } from "./types";
import { emptyWireState, type LiveSet, wireNode, wireReport, } from "./wire";

const SNAPSHOT: ObjectInfoSnapshot = {
  Source: {
    input: { required: { value: ["INT", { default: 1, },], }, },
    input_order: { required: ["value",], },
  },
  Consumer: {
    input: {
      required: { steps: ["INT", { default: 20, },], image: ["IMAGE",], },
      optional: { strength: ["FLOAT", { default: 1.0, },], },
    },
    input_order: { required: ["steps", "image",], optional: ["strength",], },
  },
  SaveImage: {
    input: { required: { images: ["IMAGE",], filename_prefix: ["STRING", { default: "ComfyUI", },], }, },
    input_order: { required: ["images", "filename_prefix",], },
  },
  ResolutionSelector: {
    input: { required: { width: ["INT", { default: 512, },], }, },
    input_order: { required: ["width",], },
  },
};

function flat(node: UiNode,): FlatNode {
  return { flatId: String(node.id,), node, instanceId: null, };
}

function link(partial: Partial<FlatLink> & Pick<FlatLink, "id" | "originId" | "targetId">,): FlatLink {
  return {
    originSlot: 0,
    targetSlot: 0,
    type: "IMAGE",
    ...partial,
  };
}

function liveSet(
  nodes: readonly FlatNode[],
  extra: Partial<LiveSet> = {},
): LiveSet {
  return {
    nodes: [...nodes,],
    byId: new Map(nodes.map((n,) => [n.flatId, n,] as const),),
    mutedDropped: [],
    bypassedDropped: [],
    bypassedById: new Map(),
    notesSkipped: [],
    ...extra,
  };
}

function wireOne(
  node: UiNode,
  links: readonly FlatLink[],
  live: LiveSet,
  promoted: Map<string, Map<string, unknown>> = new Map(),
  boundaryIds: Set<string> = new Set(),
) {
  const state = emptyWireState();
  wireNode(
    flat(node,),
    new Map(links.map((l,) => [l.id, l,] as const),),
    live,
    SNAPSHOT,
    promoted,
    boundaryIds,
    state,
    {},
  );

  return state;
}

const SOURCE_NODE: UiNode = { id: 1, type: "Source", widgets_values: [7,], };

describe("wireNode valid wiring", () => {
  it("preserves node id, class type, widget value, and link [originId, originSlot]", () => {
    const consumer: UiNode = {
      id: 2,
      type: "Consumer",
      title: "Second stage",
      widgets_values: [30,],
      inputs: [{ name: "image", type: "IMAGE", link: 10, },],
    };

    const live = liveSet([flat(SOURCE_NODE,), flat(consumer,),],);
    const state = wireOne(consumer, [link({ id: 10, originId: "1", originSlot: 2, targetId: "2", },),], live,);
    const api = state.graph["2"];
    expect(api?.class_type,).toBe("Consumer",);
    expect(api?.inputs.steps,).toBe(30,);
    expect(api?.inputs.image,).toEqual(["1", 2,],);
    expect(api?._meta?.title,).toBe("Second stage",);
    expect(state.pruned,).toEqual([],);
    expect(state.unresolved,).toEqual([],);
  });

  it("lets promoted overrides win over widgets, and links win over promoted", () => {
    const consumer: UiNode = {
      id: "sub:2",
      type: "Consumer",
      widgets_values: [30,],
      inputs: [{ name: "image", type: "IMAGE", link: 11, },],
    };

    const live = liveSet([flat(SOURCE_NODE,), flat(consumer,),],);
    const promoted = new Map([
      [
        "sub:2",
        new Map<string, unknown>([
          ["steps", 99,],
          ["image", "promoted-sentinel",],
        ],),
      ],
    ],);

    const state = wireOne(
      consumer,
      [link({ id: 11, originId: "1", targetId: "sub:2", },),],
      live,
      promoted,
    );

    expect(state.graph["sub:2"]?.inputs.steps,).toBe(99,);
    expect(state.graph["sub:2"]?.inputs.image,).toEqual(["1", 0,],);
  });

  it("produces a DAG-valid graph for a valid chain (every ref resolves, no cycle)", () => {
    const mid: UiNode = {
      id: 2,
      type: "Consumer",
      widgets_values: [5,],
      inputs: [{ name: "image", type: "IMAGE", link: 20, },],
    };

    const sink: UiNode = {
      id: 3,
      type: "SaveImage",
      widgets_values: ["out",],
      inputs: [{ name: "images", type: "IMAGE", link: 21, },],
    };

    const links = [
      link({ id: 20, originId: "1", targetId: "2", },),
      link({ id: 21, originId: "2", targetId: "3", },),
    ];

    const live = liveSet([flat(SOURCE_NODE,), flat(mid,), flat(sink,),],);
    const state = emptyWireState();
    const byId = new Map(links.map((l,) => [l.id, l,] as const),);
    for (const n of live.nodes) {
      wireNode(n, byId, live, SNAPSHOT, new Map(), new Set(), state, {},);
    }

    const ids = Object.keys(state.graph,).sort();
    expect(ids,).toEqual(["1", "2", "3",],);
    for (const node of Object.values(state.graph,)) {
      for (const value of Object.values(node.inputs,)) {
        if (Array.isArray(value,) && typeof value[0] === "string") {
          expect(Object.hasOwn(state.graph, value[0],),).toBe(true,);
        }
      }
    }

    // walked visit order proves acyclicity of the emitted refs
    const visited: string[] = [];
    const walk = (id: string, seen: Set<string>,): void => {
      expect(seen.has(id,),).toBe(false,);
      seen.add(id,);
      visited.push(id,);
      for (const value of Object.values(state.graph[id]?.inputs ?? {},)) {
        if (Array.isArray(value,) && typeof value[0] === "string") { walk(value[0], seen,); }
      }
    };

    walk("3", new Set(),);
    expect(visited,).toEqual(["3", "2", "1",],);
  });
});

describe("wireNode malformed / dangling links fail closed (prune + report, input absent)", () => {
  it("prunes a slot whose link id is not indexed, reported as from unknown", () => {
    const consumer: UiNode = {
      id: 2,
      type: "Consumer",
      widgets_values: [9,],
      inputs: [{ name: "image", type: "IMAGE", link: 404, },],
    };

    const state = wireOne(consumer, [], liveSet([flat(consumer,),],),);
    expect(state.graph["2"]?.inputs.image,).toBeUndefined();
    expect(state.pruned,).toEqual([{ node: "2", input: "image", from: "unknown", },],);
  });

  it("prunes a link from an origin that is neither live nor bypassed", () => {
    const consumer: UiNode = {
      id: 2,
      type: "Consumer",
      widgets_values: [9,],
      inputs: [{ name: "image", type: "IMAGE", link: 12, },],
    };

    const state = wireOne(
      consumer,
      [link({ id: 12, originId: "ghost", targetId: "2", },),],
      liveSet([flat(consumer,),],),
    );

    expect(state.graph["2"]?.inputs.image,).toBeUndefined();
    expect(state.pruned,).toEqual([{ node: "2", input: "image", from: "ghost", },],);
  });

  it("prunes boundary origins instead of emitting them as graph refs", () => {
    const consumer: UiNode = {
      id: 2,
      type: "Consumer",
      widgets_values: [9,],
      inputs: [{ name: "image", type: "IMAGE", link: 13, },],
    };

    const live = liveSet([flat(SOURCE_NODE,), flat(consumer,),],);
    const state = wireOne(
      consumer,
      [link({ id: 13, originId: "1", targetId: "2", },),],
      live,
      new Map(),
      new Set(["1",],),
    );

    expect(state.graph["2"]?.inputs.image,).toBeUndefined();
    expect(state.pruned,).toEqual([{ node: "2", input: "image", from: "1", },],);
  });
});

describe("wireNode bypass rewiring", () => {
  const bypassedNode: UiNode = {
    id: 8,
    type: "BypassMe",
    mode: 4,
    inputs: [{ name: "in", type: "IMAGE", link: 30, },],
  };

  it("rewires a bypassed origin through its matching linked input (multi-hop)", () => {
    const consumer: UiNode = {
      id: 2,
      type: "Consumer",
      widgets_values: [9,],
      inputs: [{ name: "image", type: "IMAGE", link: 31, },],
    };

    const secondHop: UiNode = {
      id: 9,
      type: "BypassToo",
      mode: 4,
      inputs: [{ name: "in", type: "IMAGE", link: 32, },],
    };

    const live = liveSet(
      [flat(SOURCE_NODE,), flat(consumer,),],
      {
        bypassedById: new Map([
          ["8", flat(bypassedNode,),],
          ["9", flat(secondHop,),],
        ],),
      },
    );

    const links = [
      link({ id: 30, originId: "9", targetId: "8", },),
      link({ id: 32, originId: "1", originSlot: 3, targetId: "9", },),
      link({ id: 31, originId: "8", originSlot: 4, targetId: "2", },),
    ];

    const state = wireOne(consumer, links, live,);
    expect(state.graph["2"]?.inputs.image,).toEqual(["1", 3,],);
    expect(state.pruned,).toEqual([],);
  });

  it("prunes (does not hang) when bypassed origins cycle", () => {
    const cycleA: UiNode = { id: 8, type: "BypassA", mode: 4, inputs: [{ name: "in", type: "IMAGE", link: 40, },], };
    const cycleB: UiNode = { id: 9, type: "BypassB", mode: 4, inputs: [{ name: "in", type: "IMAGE", link: 41, },], };
    const consumer: UiNode = {
      id: 2,
      type: "Consumer",
      widgets_values: [9,],
      inputs: [{ name: "image", type: "IMAGE", link: 42, },],
    };

    const live = liveSet(
      [flat(consumer,),],
      {
        bypassedById: new Map([
          ["8", flat(cycleA,),],
          ["9", flat(cycleB,),],
        ],),
      },
    );

    const links = [
      link({ id: 40, originId: "9", targetId: "8", },),
      link({ id: 41, originId: "8", targetId: "9", },),
      link({ id: 42, originId: "8", targetId: "2", },),
    ];

    const state = wireOne(consumer, links, live,);
    expect(state.graph["2"]?.inputs.image,).toBeUndefined();
    expect(state.pruned,).toEqual([{ node: "2", input: "image", from: "8", },],);
  });

  it("throws ConverterError bypass-no-passthrough for a terminal sink with no passthrough", () => {
    const sink: UiNode = {
      id: 3,
      type: "SaveImage",
      widgets_values: ["out",],
      inputs: [{ name: "images", type: "IMAGE", link: 50, },],
    };

    const deadBypass: UiNode = {
      id: 8,
      type: "BypassMe",
      mode: 4,
      inputs: [{ name: "in", type: "LATENT", link: 51, },],
    };

    const live = liveSet(
      [flat(SOURCE_NODE,), flat(sink,),],
      { bypassedById: new Map([["8", flat(deadBypass,),],],), },
    );

    const links = [
      link({ id: 51, originId: "1", targetId: "8", type: "LATENT", },),
      link({ id: 50, originId: "8", targetId: "3", },),
    ];

    expect(() => wireOne(sink, links, live,)).toThrow(ConverterError,);
    try {
      wireOne(sink, links, live,);
    } catch (err) {
      expect(err,).toBeInstanceOf(ConverterError,);
      if (err instanceof ConverterError) {
        expect(err.failure,).toEqual({
          kind: "bypass-no-passthrough",
          node: "8",
          consumer: "3",
          input: "images",
        },);
      }
    }
  });
});

describe("wireReport", () => {
  it("assembles prune/unresolved/pack/nodeCount and unreferenced-live control nodes", () => {
    const control = flat({
      id: 5,
      type: "ResolutionSelector",
      widgets_values: [768,],
      properties: { cnr_id: "pack-x", ver: "1.2.3", },
    },);

    const consumer = flat({
      id: 2,
      type: "Consumer",
      widgets_values: [9,],
      inputs: [{ name: "image", type: "IMAGE", link: 60, },],
      properties: { cnr_id: 42, },
    },);

    const live = liveSet([control, consumer,], {
      mutedDropped: ["m1",],
      bypassedDropped: ["b1",],
      notesSkipped: ["n1",],
    },);

    const state = wireOne(consumer.node, [link({ id: 60, originId: "ghost", targetId: "2", },),], live,);
    wireNode(control, new Map(), live, SNAPSHOT, new Map(), new Set(), state, {},);
    const report = wireReport(state, live,);
    expect(report.mutedDropped,).toEqual(["m1",],);
    expect(report.bypassedDropped,).toEqual(["b1",],);
    expect(report.notesSkipped,).toEqual(["n1",],);
    expect(report.prunedDangling,).toEqual([{ node: "2", input: "image", from: "ghost", },],);
    expect(report.nodeCount,).toBe(2,);
    // non-string cnr_id is dropped, never stringified into pack identity
    expect(report.packIdentity,).toContainEqual({ class: "ResolutionSelector", cnr_id: "pack-x", ver: "1.2.3", },);
    expect(report.packIdentity.find((p,) => p.class === "Consumer"),).toEqual({ class: "Consumer", },);
    expect(report.unreferencedLive,).toEqual(["5",],);
  });

  it("records pack identity from the first node of a class only", () => {
    const first = flat({ id: 1, type: "Source", widgets_values: [1,], properties: { cnr_id: "first-pack", }, },);
    const second = flat({
      id: 6,
      type: "Source",
      widgets_values: [2,],
      properties: { cnr_id: "second-pack", ver: "9", },
    },);

    const live = liveSet([first, second,],);
    const state = emptyWireState();
    wireNode(first, new Map(), live, SNAPSHOT, new Map(), new Set(), state, {},);
    wireNode(second, new Map(), live, SNAPSHOT, new Map(), new Set(), state, {},);
    const report = wireReport(state, live,);
    expect(report.packIdentity,).toEqual([{ class: "Source", cnr_id: "first-pack", },],);
  });
});

describe("unknown nodes fail closed at the converter entry", () => {
  it("throws ConverterError unknown-class for a node type absent from the snapshot", () => {
    const workflow = { nodes: [{ id: 1, type: "NoSuchClassXYZ", widgets_values: [1,], },], };
    expect(() => convertWorkflow(workflow, SNAPSHOT,)).toThrow(ConverterError,);
    try {
      convertWorkflow(workflow, SNAPSHOT,);
    } catch (err) {
      if (err instanceof ConverterError) {
        expect(err.failure.kind,).toBe("unknown-class",);
      } else {
        throw err;
      }
    }
  });
});
