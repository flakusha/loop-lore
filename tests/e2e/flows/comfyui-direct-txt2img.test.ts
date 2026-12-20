// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * E2E: minimal live txt2img against a standalone ComfyUI on 8188.
 *
 * Exercises the converter live: the UI-format original
 * `configs/workflows/originals/sdxl-wf.json` is converted against the
 * pinned `/object_info` snapshot, placeholders are bound (steps/size
 * overridden down for speed), and the graph is submitted through the
 * production `ComfyUIClient`.
 *
 * Gating follows the existing e2e convention (`local-comfyui-ivss`):
 * the render leg runs only with `E2E_LOCAL_LIVE=1`; otherwise (or when
 * the server is unreachable) the test returns without submitting.
 * Base URL defaults to a direct standalone server and can be pointed
 * elsewhere with `E2E_COMFYUI_BASE_URL`.
 */
import { describe, expect, test, } from "bun:test";
import { convertWorkflow, } from "../../../src/generation/comfyui-converter/index";
import { loadPinnedObjectInfo, } from "../../../src/generation/comfyui-converter/schema-authority";
import type { UiWorkflow, } from "../../../src/generation/comfyui-converter/types";
import { ComfyUIClient, type ComfyUIWorkflow, } from "../../../src/generation/providers/comfyui";
import {
  assertPlaceholdersResolved,
  buildSubstitutionVars,
  substituteWorkflow,
} from "../../../src/generation/workflow-substitutor";

const BASE = process.env.E2E_COMFYUI_BASE_URL ?? "http://127.0.0.1:8188";
const LIVE = process.env.E2E_LOCAL_LIVE === "1";

/** @returns whether the ComfyUI server answers /system_stats */
async function reachable(): Promise<boolean> {
  try {
    const res = await fetch(`${BASE}/system_stats`, {
      signal: AbortSignal.timeout(3_000,),
    },);

    return res.ok;
  } catch {
    return false;
  }
}

describe("live ComfyUI txt2img via converter (8188)", () => {
  test("converted sdxl-wf submits and produces an image", async () => {
    if (!LIVE) { return; }
    if (!(await reachable())) { return; }

    const ui = await Bun.file(
      "configs/workflows/originals/sdxl-wf.json",
    ).json() as UiWorkflow;

    const snapshot = await loadPinnedObjectInfo();
    const { graph, report, } = convertWorkflow(ui, snapshot,);
    expect(report.unresolvedInputs,).toEqual([],);

    const vars = buildSubstitutionVars({
      prompt: "a small red cube on a studio table",
      width: 512,
      height: 512,
      steps: 4,
      seed: 42,
    },);

    // assertPlaceholdersResolved guarantees every string placeholder is bound;
    // the substitutor type widens string leaves, so narrow back to the client shape.
    const workflow = substituteWorkflow(graph, vars,) as ComfyUIWorkflow;
    assertPlaceholdersResolved(workflow, vars,);

    const client = new ComfyUIClient({
      baseUrl: BASE,
      timeout: 300_000,
      pollIntervalMs: 2_000,
    },);

    const { prompt_id, } = await client.submitWorkflow(workflow,);
    expect(prompt_id,).toBeTruthy();

    const files = await client.waitForCompletion(prompt_id, 300_000,);
    expect(files.length,).toBeGreaterThan(0,);
  }, 360_000,);
});
