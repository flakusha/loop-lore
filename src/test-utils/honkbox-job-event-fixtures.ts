// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Shared honkbox job/event conformance fixtures (e87b063): one probe,
 * job_result frame and SSE frame builder for the delivery/ingest suites. */
import { type HonkboxProbeSuccess, parseHonkboxCapabilities, } from "../integrations/honkbox/capabilities";
import { jsonStringifyOr, } from "../utils";

/**
 * Probe with the two delivery prerequisites the ingest asserts.
 * @throws {Error} when the delivery probe fixture does not parse
 */
export function honkboxDeliveryProbe(): HonkboxProbeSuccess {
  const parsed = parseHonkboxCapabilities({
    api_version: "v1",
    features: { artifact_delivery: true, },
    storage: { data_dir_present: true, },
    openapi: "/v1/openapi.json",
    models: "/v1/models",
  },);

  if (!parsed.ok) { throw new Error("delivery probe fixture did not parse",); }
  return { ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 1, };
}

/** Representative job_result frame with artifact metadata and annotations. */
export const HONKBOX_JOB_RESULT_FRAME = {
  event: "job_result",
  id: "job-42",
  kind: "image",
  model: "sdxl",
  started_at_ms: 1_700_000_000_000,
  interruptible: true,
  cancelled: false,
  step: 24,
  total_steps: 24,
  pct: 100,
  artifact_id: "art-1",
  sha256: "0123456789abcdef",
  size_bytes: 1024,
  artifact_name: "render.png",
  artifact_kind: "image",
  artifact_index: 0,
  artifact_primary: true,
  annotations: [
    { score: 0.93, classes: ["safe",], model_version: "nsfw-v2", },
    { score: 1.4, classes: ["bad",], model_version: "nsfw-v2", },
    { score: 0.4, classes: ["safe",], },
    null,
    "not-an-object",
  ],
} as const;

/** One SSE frame; `id:` is the honkbox resume cursor, not a data field. */
export function honkboxSseFrame(event: string, data: unknown, cursor: number,): string {
  return `id: ${cursor}\nevent: ${event}\ndata: ${jsonStringifyOr(data,)}\n\n`;
}
