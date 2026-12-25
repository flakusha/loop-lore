// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Golden fixture guard for the honkbox GET /v1/capabilities contract.
 *
 * The document mirrors the landed Capabilities/FeatureFlags shape; it is a
 * static payload, so the suite needs no network, process or fetch stub.
 */
import { describe, expect, test, } from "bun:test";
import CAPABILITIES_FIXTURE from "./__fixtures__/capabilities.json";
import { HONKBOX_FEATURE_KEYS, isHonkboxFeatureEnabled, parseHonkboxCapabilities, } from "./capabilities";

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

    // Reconciled keys: imageOps/tools/recognition are NOT honkbox
    // FeatureFlags — they gate on the same-named top-level Capabilities
    // sections (`image_ops`, `tools`, `recognition`), which the fixture
    // advertises. imageOps additionally carries the matting liveness flag.
    expect(isHonkboxFeatureEnabled(probe, "imageOps",),).toBe(true,);
    expect(isHonkboxFeatureEnabled(probe, "tools",),).toBe(true,);
    expect(isHonkboxFeatureEnabled(probe, "recognition",),).toBe(true,);
    expect(caps.imageOps,).toEqual({ ops: ["resize", "crop",], mattingAvailable: true, },);
    expect(caps.tools?.parallelToolCalls,).toBe(false,);
    expect(caps.recognition,).toEqual({ barcode: true, ocr: true, },);
  });

  test("honkbox-only feature flags parse-forward-compatibly but are not consumed", () => {
    // realtime/moe_cache/kv_quant/spec_decoding/vae_clip/rag are real
    // honkbox FeatureFlags in the fixture, but no loop-lore caller needs
    // them: decided DROP (see HONKBOX_FEATURE_KEYS doc). The parser must
    // ignore them, never surface them as loop-lore features.
    const parsed = parseHonkboxCapabilities(CAPABILITIES_FIXTURE,);
    expect(parsed.ok,).toBe(true,);
    if (!parsed.ok) { return; }
    const keys = HONKBOX_FEATURE_KEYS as readonly string[];
    for (const notConsumed of ["realtime", "moe_cache", "kv_quant", "spec_decoding", "vae_clip", "rag",]) {
      expect(keys.includes(notConsumed,),).toBe(false,);
    }

    for (const wireKey of ["realtime", "moe_cache", "kv_quant", "spec_decoding", "vae_clip", "rag",]) {
      expect(wireKey in parsed.capabilities.features,).toBe(false,);
    }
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
