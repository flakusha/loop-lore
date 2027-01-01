// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  findReferenceCapability,
  isProbed,
  orderReferences,
  type ReferenceCapability,
  type ReferenceSpec,
  validateReferenceRequest,
} from "./reference-capability";

const ref = (assetId: string, order: number,): ReferenceSpec => ({
  assetId,
  role: "reference",
  order,
});

const probedSingle: ReferenceCapability = {
  family: "single-ref",
  maxReferences: 1,
  supportsMask: false,
  supportsStrength: true,
  denoiseRange: { min: 0.1, max: 0.9, },
  supportsLora: false,
  resolution: { min: 256, max: 2048, multipleOf: 32, },
  vramFloorGb: 12,
  expectedLatencySec: { min: 10, max: 60, },
  probedAt: "2026-07-28T00:00:00Z",
  probedHost: "rx7900xt-test",
};

describe("validateReferenceRequest", () => {
  test("maxReferences 1 rejects a 3-reference request naming the ceiling", () => {
    const violations = validateReferenceRequest(probedSingle, {
      references: [ref("a", 0,), ref("b", 1,), ref("c", 2,),],
    },);

    expect(violations.map((v,) => v.code),).toContain("too-many-references",);
    const v = violations.find((x,) => x.code === "too-many-references")!;
    expect(v.family,).toBe("single-ref",);
    expect(v.limit,).toContain("1",);
    expect(v.supplied,).toContain("3",);
  });

  test("a conforming request passes", () => {
    expect(
      validateReferenceRequest(probedSingle, {
        references: [ref("a", 0,),],
        denoise: 0.5,
        width: 1024,
        height: 768,
        requiresStrength: true,
      },),
    ).toEqual([],);
  });

  test("out-of-range denoise and resolution fail", () => {
    const codes = validateReferenceRequest(probedSingle, {
      references: [ref("a", 0,),],
      denoise: 1,
      width: 1000,
    },).map((v,) => v.code);

    expect(codes,).toContain("denoise-out-of-range",);
    expect(codes,).toContain("resolution-out-of-range",);
  });

  test("unsupported mask/LoRA fail", () => {
    const codes = validateReferenceRequest(probedSingle, {
      references: [ref("a", 0,),],
      requiresMask: true,
      requiresLora: true,
    },).map((v,) => v.code);

    expect(codes,).toContain("unsupported-mask",);
    expect(codes,).toContain("unsupported-lora",);
  });

  test("unknown family is an explicit rejection", () => {
    const violations = validateReferenceRequest(undefined, {
      references: [ref("a", 0,),],
    },);

    expect(violations,).toHaveLength(1,);
    expect(violations[0]!.code,).toBe("unknown-family",);
  });

  test("unprobed family is distinguishable from measured support", () => {
    const cap = findReferenceCapability("krea-2",)!;
    expect(isProbed(cap,),).toBe(false,);
    expect(cap.maxReferences,).toBeNull();
    const codes = validateReferenceRequest(cap, {
      references: [ref("a", 0,),],
    },).map((v,) => v.code);

    expect(codes,).toContain("unprobed-family",);
  });
});

describe("orderReferences", () => {
  test("preserves declared order end to end", () => {
    const ordered = orderReferences([
      { assetId: "c", role: "style", order: 2, },
      { assetId: "a", role: "pose_layout", order: 0, },
      { assetId: "b", role: "reference", order: 1, },
    ],);

    expect(ordered.map((r,) => r.assetId),).toEqual(["a", "b", "c",],);
    expect(ordered.map((r,) => r.role),).toEqual([
      "pose_layout",
      "reference",
      "style",
    ],);
  });
});

describe("shipped capability records", () => {
  const families = ["qwen-image-edit", "flux-kontext", "krea-2", "klein",];

  test("every shipped family resolves through the lookup; unknown families do not", () => {
    for (const family of families) {
      expect(findReferenceCapability(family,)?.family,).toBe(family,);
    }

    expect(findReferenceCapability("not-a-family",),).toBeUndefined();
  });

  test("every shipped record declares exactly the ReferenceCapability keys", () => {
    for (const family of families) {
      const cap = findReferenceCapability(family,);
      expect(Object.keys(cap!,).sort(),).toEqual(Object.keys(probedSingle,).sort(),);
    }
  });

  test("all shipped records are unprobed: null probe facts, no permissive defaults", () => {
    for (const family of families) {
      const cap = findReferenceCapability(family,)!;
      expect(isProbed(cap,),).toBe(false,);
      expect(cap.probedAt,).toBeNull();
      expect(cap.probedHost,).toBeNull();
      expect(cap.maxReferences,).toBeNull();
    }
  });

  test("qwen-image-edit carries the measured 20GB VRAM floor; peers stay null", () => {
    expect(findReferenceCapability("qwen-image-edit",)?.vramFloorGb,).toBe(20,);
    expect(findReferenceCapability("flux-kontext",)?.vramFloorGb,).toBeNull();
    expect(findReferenceCapability("krea-2",)?.vramFloorGb,).toBeNull();
    expect(findReferenceCapability("klein",)?.vramFloorGb,).toBeNull();
  });
});
