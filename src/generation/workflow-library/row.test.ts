// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct tests for `missingRequiredNodes`: ClassName and UPPERCASE spelling
 * matching against installed node info, preserving declaration order, and
 * treating an unreadable payload as having no declared requirements.
 */
import { describe, expect, test, } from "bun:test";

import type { ComfyUINodeInfo, } from "../providers/comfyui";
import { missingRequiredNodes, type WorkflowRow, } from "./row";

function nodeInfo(name: string,): ComfyUINodeInfo {
  return {
    name,
    display_name: name,
    category: "test",
    input: {},
    output: [],
    output_name: [],
  };
}

function payloadFor(requiredNodes: string[],): string {
  return JSON.stringify({
    body: { "1": { class_type: "KSampler", inputs: {}, }, },
    category: "txt2img",
    parameters: [],
    requiredNodes,
  },);
}

function rowWith(payload: string,): WorkflowRow {
  return {
    id: "workflow-row-test",
    name: "Workflow Row Test",
    description: null,
    model_family: null,
    payload,
    is_default: "0",
    enabled: "1",
    lora_slots: null,
    min_vram: null,
  };
}

function rowRequiring(requiredNodes: string[],): WorkflowRow {
  return rowWith(payloadFor(requiredNodes,),);
}

describe("missingRequiredNodes", () => {
  test("returns nothing when every declared ClassName is installed", () => {
    const installed = [nodeInfo("KSampler",), nodeInfo("SaveImage",),];
    expect(missingRequiredNodes(rowRequiring(["KSampler", "SaveImage",],), installed,),).toEqual([],);
  });

  test("accepts UPPERCASE declarations against ComfyUI ClassName spellings", () => {
    const installed = [nodeInfo("KSampler",), nodeInfo("CheckpointLoaderSimple",),];
    expect(
      missingRequiredNodes(rowRequiring(["KSAMPLER", "CHECKPOINTLOADERSIMPLE",],), installed,),
    ).toEqual([],);
  });

  test("accepts a mix of ClassName and UPPERCASE declarations", () => {
    const installed = [nodeInfo("KSampler",), nodeInfo("SaveImage",),];
    expect(missingRequiredNodes(rowRequiring(["KSampler", "SAVEIMAGE",],), installed,),).toEqual([],);
  });

  test("reports missing classes in declaration order", () => {
    const installed = [nodeInfo("KSampler",), nodeInfo("SaveImage",),];
    expect(
      missingRequiredNodes(rowRequiring(["SaveImage", "MissingOne", "KSampler", "MissingTwo",],), installed,),
    ).toEqual(["MissingOne", "MissingTwo",],);
  });

  test("returns every declaration when no nodes are installed", () => {
    expect(missingRequiredNodes(rowRequiring(["KSampler", "SaveImage",],), [],),).toEqual([
      "KSampler",
      "SaveImage",
    ],);
  });

  test("returns an empty list for invalid or unreadable payloads", () => {
    expect(missingRequiredNodes(rowWith("{not json",), [nodeInfo("KSampler",),],),).toEqual([],);
    expect(
      missingRequiredNodes(
        rowWith(JSON.stringify({ body: {}, category: "txt2img", parameters: [], },),),
        [nodeInfo("KSampler",),],
      ),
    ).toEqual([],);

    expect(
      missingRequiredNodes(
        rowWith(JSON.stringify({ category: "txt2img", parameters: [], requiredNodes: ["KSampler",], },),),
        [],
      ),
    ).toEqual([],);
  });
});
