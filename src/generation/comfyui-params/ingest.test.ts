// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * UI-format ingest: green row plus the two uncertain edges.
 *
 * Green ingests the v-0010 fixture through the full chain; the edges pin
 * fail-closed (probe red yields diagnostics with no row) and idempotent
 * re-ingest (operator labels survive a second run). Format sniffing is
 * certain by construction, so it carries no test.
 *
 * Resource contract: each test rebuilds its own in-memory workflow copy —
 * the fixture file is read fresh and the `[p]` mark applied in memory, so
 * the committed file is never written. Shared state is the fixture plus
 * the snapshot, read-only. No sockets, no tmp files, no DB; every test
 * passes alone, in any order, and under the default parallel runner.
 */
import { describe, expect, it, } from "bun:test";
import { readFileSync, } from "node:fs";
import type { ObjectInfoSnapshot, UiWorkflow, } from "../comfyui-converter/types";
import { rowToPayload, } from "../workflow-library/row";
import { IngestError, type IngestSuccess, ingestWorkflow, } from "./ingest";

const DIR = "src/generation/comfyui-converter/fixtures";

function markedWorkflow(): UiWorkflow {
  const raw = JSON.parse(
    readFileSync(`${DIR}/v-0010-dasiwa-minimax.json`, "utf8",),
  ) as UiWorkflow;

  return {
    ...raw,
    nodes: (raw.nodes ?? []).map((node,) => node.id === 1512 ? { ...node, title: "[p] Settings", } : node),
  };
}

/** v-0010 losses with no passthrough source (loader/saver bypass -> disabled switches). */
const ALLOWED_V0010_LOSSES = [
  "2766.target_02",
  "1512:2449.target_02",
  "1512:2716.target_03",
  "1512:2749.target_01",
];

function snapshotOf(): ObjectInfoSnapshot {
  return JSON.parse(readFileSync(`${DIR}/object-info.json`, "utf8",),) as ObjectInfoSnapshot;
}

describe("ingestWorkflow", () => {
  it("ingests the marked v-0010 file to a runnable row", () => {
    const result = ingestWorkflow({
      workflow: markedWorkflow(),
      workflowId: "v-0010",
      snapshot: snapshotOf(),
      expectedOutputKind: "video",
      category: "txt2img",
      allowedConversionLosses: ALLOWED_V0010_LOSSES,
    },);

    if (!result.ok) {
      throw new Error(`expected green ingest: ${result.probe.errors.join("; ",)}`,);
    }

    const green = result as IngestSuccess;
    expect(green.probe.ok,).toBe(true,);
    expect(green.row.id,).toBe("v-0010",);
    expect(green.row.enabled,).toBe("enabled",);
    expect(green.row.probe_status,).toBe("passing",);
    expect(green.payload.parameters.length,).toBeGreaterThan(0,);
    const roundTripped = rowToPayload(green.row,);
    expect(roundTripped,).not.toBeNull();
  });

  it("returns no row when the probe is red", () => {
    const result = ingestWorkflow({
      workflow: markedWorkflow(),
      workflowId: "v-0010",
      snapshot: snapshotOf(),
      expectedOutputKind: "audio",
      category: "txt2img",
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.probe.ok,).toBe(false,);
    expect("row" in result,).toBe(false,);
  });

  it("returns no row for a bound empty-combo input", () => {
    const snapshot: ObjectInfoSnapshot = {
      ControlNetLoader: {
        input: { required: { control_net_name: [[],], }, },
        input_order: { required: ["control_net_name",], },
      },
      SaveImage: {
        input: {
          required: { images: ["IMAGE",], },
          optional: { filename_prefix: ["STRING",], },
        },
        input_order: { required: ["images",], optional: ["filename_prefix",], },
      },
    };

    const workflow = {
      nodes: [
        {
          id: 1,
          type: "ControlNetLoader",
          title: "[p] control",
          inputs: [{ name: "control_net_name", type: "COMBO", link: null, widget: { name: "control_net_name", }, },],
          widgets_values_named: { control_net_name: "model.safetensors", },
        },
        {
          id: 2,
          type: "SaveImage",
          inputs: [{ name: "images", type: "IMAGE", link: 10, },],
          widgets_values_named: { filename_prefix: "out", },
        },
      ],
      links: [[10, 1, 0, 2, 0, "IMAGE",],],
    } as unknown as UiWorkflow;

    const result = ingestWorkflow({
      workflow,
      workflowId: "empty-combo",
      snapshot,
      expectedOutputKind: "image",
      category: "txt2img",
    },);

    expect(result.ok,).toBe(false,);
    expect("row" in result,).toBe(false,);
    if (result.ok) { return; }
    expect(result.probe.errors.some((error,) =>
      error.includes("empty-combo",) &&
      error.includes("1.control_net_name (ControlNetLoader)",)
    ),).toBe(true,);
  });

  it("keeps operator labels on idempotent re-ingest", () => {
    const first = ingestWorkflow({
      workflow: markedWorkflow(),
      workflowId: "v-0010",
      snapshot: snapshotOf(),
      expectedOutputKind: "video",
      category: "txt2img",
      allowedConversionLosses: ALLOWED_V0010_LOSSES,
    },);

    if (!first.ok) {
      throw new Error(`expected green ingest: ${first.probe.errors.join("; ",)}`,);
    }

    const edited = first.payload.parameters.map((parameter,) => ({
      ...parameter,
      label: `Operator ${parameter.name}`,
    }));

    const second = ingestWorkflow({
      workflow: markedWorkflow(),
      workflowId: "v-0010",
      snapshot: snapshotOf(),
      expectedOutputKind: "video",
      category: "txt2img",
      existing: edited,
      allowedConversionLosses: ALLOWED_V0010_LOSSES,
    },);

    if (!second.ok) {
      throw new Error(`expected green re-ingest: ${second.probe.errors.join("; ",)}`,);
    }

    expect(second.payload.parameters.map((parameter,) => parameter.label),)
      .toEqual(edited.map((parameter,) => parameter.label),);
  });

  it("rejects an API-format graph without converting it", () => {
    const first = ingestWorkflow({
      workflow: markedWorkflow(),
      workflowId: "v-0010",
      snapshot: snapshotOf(),
      expectedOutputKind: "video",
      category: "txt2img",
      allowedConversionLosses: ALLOWED_V0010_LOSSES,
    },);

    if (!first.ok) {
      throw new Error(`expected green ingest: ${first.probe.errors.join("; ",)}`,);
    }

    expect(() =>
      ingestWorkflow({
        workflow: first.payload.body as unknown as UiWorkflow,
        workflowId: "v-0010",
        snapshot: snapshotOf(),
        expectedOutputKind: "video",
        category: "txt2img",
      },)
    ).toThrow(IngestError,);
  });

  it("rejects a workflow with an unresolved input, naming it", () => {
    const workflow: UiWorkflow = {
      nodes: [
        { id: 1, type: "EmptyLatentImage", widgets_values: [64, 64, 1, "extra",], },
        {
          id: 2,
          type: "SaveImage",
          inputs: [{ name: "images", type: "IMAGE", link: 5, },],
        },
      ],
      links: [[5, 1, 0, 2, 0, "IMAGE",],],
    };

    const result = ingestWorkflow({
      workflow,
      workflowId: "unresolved-fixture",
      snapshot: snapshotOf(),
      expectedOutputKind: "image",
      category: "txt2img",
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect("row" in result,).toBe(false,);
    expect(result.probe.errors.join("; ",),).toContain("1.widgets[3]",);
  });
});
