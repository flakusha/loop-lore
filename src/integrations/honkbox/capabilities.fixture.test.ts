// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Golden fixture guard for the honkbox GET /v1/capabilities contract.
 *
 * The document mirrors the landed Capabilities/FeatureFlags shape; it is a
 * static payload, so the suite needs no network, process or fetch stub.
 */
import { describe, expect, test, } from "bun:test";
import { isHonkboxFeatureEnabled, parseHonkboxCapabilities, } from "./capabilities";

/** Representative honkbox capabilities response (api-types field names). */
const CAPABILITIES_FIXTURE = {
  api_version: "v1",
  server: { name: "honkbox", version: "0.9.4", },
  features: {
    vision: { built: true, models: 3, },
    controlnet: { available: true, models: 2, },
    lora: true,
    video: true,
    decisions: true,
    audio_cpp: { built: true, stt_families: ["qwen3_asr",], tts_families: ["kokoro",], },
    jobs: true,
    events: true,
    vad: true,
    experimental_ash_sd: false,
    blender: true,
    openscad: true,
    artifact_delivery: true,
    rerank: true,
    python_sidecar: false,
    texture_postprocess: true,
    fizgig: false,
    residency_control: false,
  },
  formats: {
    read: ["png", "jpeg", "webp",],
    write: [{ format: "png", compression: false, }, { format: "jpeg", compression: true, },],
    limits: {
      output_compression: { min: 0, max: 100, applies_to: "jpeg", },
      body_bytes: 20_971_520,
    },
  },
  auth: { mode: "bearer", },
  queue: {
    gpu_slots: 2,
    queue_wait_secs: 45,
    retry_after_secs: 2,
    kinds: [
      { kind: "sd", queue_cap: 8, ttl_secs: 120, },
      { kind: "video", queue_cap: 2, ttl_secs: 300, },
    ],
  },
  image_ops: { ops: ["resize", "crop",], matting_available: true, },
  tools: {
    tool_choice_honored: ["auto", "none",],
    tool_choice_clamped: ["required",],
    tool_choice_named_function_clamped: true,
    parallel_tool_calls: false,
  },
  recognition: { barcode: true, ocr: true, },
  external_tools: {
    tools: [{
      id: "blender",
      version: "4.3",
      capabilities: ["mesh", "render",],
      devices: ["gpu",],
      available: true,
    },],
  },
  storage: { data_dir_present: true, },
  nsfw: { available: true, policy: "tag", model_version: "nsfw-v2", threshold: 0.7, },
  mesh: { enabled: true, upstreams: [], models: [], last_observation_ms: 0, stale: false, },
  signed_urls: { enabled: true, ttl_secs: 300, },
  scopes: { enabled: true, scopes: ["HONKBOX_READ_KEY", "HONKBOX_WRITE_KEY",], },
  licenses: {
    rows: [{
      license: "CC-BY-4.0",
      license_url: "https://example.test/license",
      territory: "global",
      commercial_terms: "attribution",
      gated: false,
      attribution_text: "honkbox fixture",
    },],
  },
  openapi: "/v1/openapi.json",
  models: "/v1/models",
} as const;

describe("honkbox /v1/capabilities golden fixture", () => {
  test("parses key fields and feature flags from the landed payload shape", () => {
    const parsed = parseHonkboxCapabilities(CAPABILITIES_FIXTURE,);
    expect(parsed.ok,).toBe(true,);
    if (!parsed.ok) { return; }
    const caps = parsed.capabilities;

    expect(caps.apiVersion,).toBe("v1",);
    expect(caps.server,).toEqual({ name: "honkbox", version: "0.9.4", },);
    expect(caps.features.vision,).toEqual({ built: true, models: 3, },);
    expect(caps.features.controlnet,).toEqual({ available: true, models: 2, },);
    expect(caps.features.audioCpp,).toEqual({
      built: true,
      sttFamilies: ["qwen3_asr",],
      ttsFamilies: ["kokoro",],
    },);

    expect(caps.features.artifactDelivery,).toBe(true,);
    expect(caps.features.openscad,).toBe(true,);
    expect(caps.auth.mode,).toBe("bearer",);
    expect(caps.queue.gpuSlots,).toBe(2,);
    expect(caps.queue.kinds,).toEqual([
      { kind: "sd", queueCap: 8, ttlSecs: 120, },
      { kind: "video", queueCap: 2, ttlSecs: 300, },
    ],);

    expect(caps.formats.read,).toEqual(["png", "jpeg", "webp",],);
    expect(caps.formats.limits.bodyBytes,).toBe(20_971_520,);
    expect(caps.storage.dataDirPresent,).toBe(true,);
    expect(caps.scopes?.consumers,).toEqual(["HONKBOX_READ_KEY", "HONKBOX_WRITE_KEY",],);
    expect(caps.externalTools?.tools[0]?.id,).toBe("blender",);
    expect(caps.licenses?.rows[0]?.license,).toBe("CC-BY-4.0",);
    expect(caps.openapi,).toBe("/v1/openapi.json",);
    expect(caps.models,).toBe("/v1/models",);

    const probe = { ok: true, capabilities: caps, supported: true, latencyMs: 1, } as const;
    expect(isHonkboxFeatureEnabled(probe, "artifactDelivery",),).toBe(true,);
    expect(isHonkboxFeatureEnabled(probe, "jobs",),).toBe(true,);
    expect(isHonkboxFeatureEnabled(probe, "mesh",),).toBe(true,);
    expect(isHonkboxFeatureEnabled(probe, "fizgig",),).toBe(false,);
  });

  test("unknown top-level and feature keys are non-fatal", () => {
    const parsed = parseHonkboxCapabilities({
      ...CAPABILITIES_FIXTURE,
      future_top_level: { enabled: true, },
      features: { ...CAPABILITIES_FIXTURE.features, future_feature: { built: true, }, },
    },);

    expect(parsed.ok,).toBe(true,);
    if (!parsed.ok) { return; }
    const caps = parsed.capabilities;
    expect(caps.apiVersion,).toBe("v1",);
    expect(caps.features.artifactDelivery,).toBe(true,);
    expect(caps.storage.dataDirPresent,).toBe(true,);
    expect("future_top_level" in caps,).toBe(false,);
    expect("future_feature" in caps.features,).toBe(false,);
  });
});
