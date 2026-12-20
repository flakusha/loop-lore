// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Real-workflow coverage: the v-0010 Director graph converted offline
 * against the pinned fixture, plus the i-0037 control failing closed on
 * its fixture-only ApplyMossImageEdit class (dropped from the capture).
 *
 * Parallel-safety contract: every `it` owns its conversion. The converter
 * is a pure function over parsed JSON, so each test re-parses its fixture
 * files and converts locally — no shared `graph`/`report` across tests,
 * no shared mutable state, no tmp resources, no ordering dependence. File
 * reads are read-only (fixtures are never written); JSON.parse per test
 * keeps the parsed inputs unshared too.
 */
import { describe, expect, it, } from "bun:test";
import { readFileSync, } from "node:fs";
import { validateWorkflowPayload, } from "../workflow-library/validate";
import { findDeadNodes, } from "../workflow-loader/workflow-validation";
import { type ConverterError, convertWorkflow, } from "./index";
import type { ConversionResult, ObjectInfoSnapshot, UiWorkflow, } from "./types";

const DIR = "src/generation/comfyui-converter/fixtures";

function load(name: string,): unknown {
  return JSON.parse(readFileSync(`${DIR}/${name}`, "utf8",),);
}

function snapshot(): ObjectInfoSnapshot {
  return load("object-info.json",) as ObjectInfoSnapshot;
}

/** Fresh per-test conversion of the v-0010 Director fixture. */
function convertDirector(): ConversionResult {
  const workflow = load("v-0010-dasiwa-minimax.json",) as UiWorkflow;
  return convertWorkflow(workflow, snapshot(),);
}

/** Fresh per-test conversion of the i-0037 round-trip control. */
function convertControl(): ConversionResult {
  const workflow = load("i-0037-moss-edit-s.json",) as UiWorkflow;
  return convertWorkflow(workflow, snapshot(),);
}

describe("v-0010 Director workflow", () => {
  it("flattens to a submittable graph with colon-path ids", () => {
    const { graph, report, } = convertDirector();
    // 41, not 42: the frontend-only Reroute node (1512:2738) is dropped
    // and its consumer rewired (see "routes boundary links" below).
    expect(report.nodeCount,).toBe(41,);
    expect(report.unresolvedInputs,).toEqual([],);
    for (const id of Object.keys(graph,)) {
      expect(id,).not.toContain("undefined",);
    }

    expect(graph["1512:2598"],).toBeDefined();
    expect(graph["1512:2701"],).toBeDefined();
    expect(graph["1512:2738"],).toBeUndefined();
  });

  it("rewires consumers of upstream mode-4 bypass nodes to passthrough sources", () => {
    const { graph, report, } = convertDirector();
    // Every non-executing node in this Operator save is mode 4 (bypass), not
    // mode 2 (mute); mode-2 muting is covered in converter.test.ts.
    expect(report.mutedDropped,).toEqual([],);
    expect(report.bypassedDropped,).toEqual([
      "2760",
      "2753",
      "1512:2079",
      "1512:2537",
      "1512:2714",
      "1512:2715",
      "1512:2546",
      "1512:2717",
      "1512:2532",
      "1512:2740",
      "1512:2741",
      "1512:2528",
      "1512:2810",
      "1512:2814",
      "1512:2816",
    ],);

    expect(graph["2760"],).toBeUndefined();
    expect(graph["1512:2079"],).toBeUndefined();
    expect(graph["2766"]?.inputs["target_01"],).toEqual(["1512:2671", 0,],);
    expect(graph["2568"]?.inputs["images"],).toEqual(["1512:2671", 0,],);
    expect(report.prunedDangling,).toEqual([
      { node: "2766", input: "target_02", from: "2753", },
      { node: "1512:2449", input: "target_02", from: "1512:2079", },
      { node: "1512:2716", input: "target_03", from: "1512:2714", },
      { node: "1512:2749", input: "target_01", from: "1512:2810", },
    ],);
  });

  it("routes boundary links and promoted overrides", () => {
    const { graph, } = convertDirector();
    expect(graph["1512:2598"]?.inputs["sampler_name"],).toBe("euler_ancestral",);
    expect(graph["1512:2701"]?.inputs["guide"],).toEqual(["2730", 0,],);
    // Reroute 1512:2738 is frontend-only: its consumer rewires straight
    // to the reroute’s own input source (2739 slot 1).
    expect(graph["1512:2738"],).toBeUndefined();
    expect(graph["1512:2591"]?.inputs["noise"],).toEqual(["2739", 1,],);
    expect(graph["2678"]?.inputs["model"],).toEqual(["2730", 5,],);
  });

  it("preserves hidden JSON widgets and drops frontend-only state", () => {
    const { graph, } = convertDirector();
    const director = graph["2730"]?.inputs ?? {};
    expect(typeof director["timeline_data"],).toBe("string",);
    expect(typeof director["builder_state"],).toBe("string",);
    expect("minimax_h3_director_ui" in director,).toBe(false,);
    const seeds = graph["2739"]?.inputs ?? {};
    expect("dasiwa_seed_control_ui" in seeds,).toBe(false,);
    expect(typeof seeds["seed_value"],).toBe("number",);
  });

  it("emits pack identity for downstream presence checks", () => {
    const { report, } = convertDirector();
    // 25, not 26: Reroute no longer reaches the graph/pack identity.
    expect(report.packIdentity,).toHaveLength(25,);
    expect(report.notesSkipped,).toHaveLength(11,);
  });

  it("accepts converted control/config nodes as legitimate unreferenced sinks", () => {
    const { graph, report, } = convertDirector();
    expect(report.unreferencedLive.length,).toBeGreaterThan(0,);
    // The converter reports these ids for UI bookkeeping; the sink registry
    // now knows their classes are live, so the flat graph loads without an override.
    expect(findDeadNodes(graph,),).toEqual([],);
    const payload = {
      body: graph,
      category: "txt2img",
      parameters: [],
      requiredNodes: [],
    };

    expect(validateWorkflowPayload(payload,).ok,).toBe(true,);
  });
});

describe("i-0037 round-trip control", () => {
  // ApplyMossImageEdit was a fixture-only reconstruction (pack absent
  // live); the captured snapshot drops it, so conversion fails closed
  // as unknown-class instead of silently using an unattested class.
  it("fails closed on the fixture-only ApplyMossImageEdit class", () => {
    let failure: string | undefined;
    try {
      convertControl();
    } catch (error) {
      failure = (error as ConverterError).failure.kind;
    }

    expect(failure,).toBe("unknown-class",);
  });
});
