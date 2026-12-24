// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  MAX_RIG_BASE_DIMENSION,
  MAX_RIG_EXPRESSIONS,
  MAX_RIG_PARTS,
  MAX_RIG_POSES,
  parseRigManifest,
  RIG_MANIFEST_VERSION,
  sortRigPartsForDraw,
} from "./index";

const VALID = {
  version: "rig-manifest/v1",
  name: "suzu",
  baseSize: { w: 1024, h: 1024, },
  parts: [
    { id: "body", assetId: "asset-body", z: 0, x: 0, y: 0, anchorX: 0.5, anchorY: 1.0, enabled: true, },
    { id: "head", assetId: "asset-head", z: 10, x: 0, y: -100, anchorX: 0.5, anchorY: 0.9, },
  ],
  poses: { idle: { enabled: { body: true, head: true, }, }, },
  expressions: { happy: { head: { visible: true, assetId: "asset-head-happy", }, }, },
  metadata: { author: "test", },
};

describe("parseRigManifest", () => {
  test("accepts a valid v1 manifest", () => {
    const res = parseRigManifest(VALID,);
    expect(RIG_MANIFEST_VERSION,).toBe("rig-manifest/v1",);
    expect(res.ok,).toBe(true,);
    if (!res.ok) { return; }
    expect(res.manifest.version,).toBe("rig-manifest/v1",);
    expect(res.manifest.name,).toBe("suzu",);
    expect(res.manifest.baseSize,).toEqual({ w: 1024, h: 1024, },);
    expect(res.manifest.parts,).toHaveLength(2,);
    expect(res.manifest.parts[0]?.id,).toBe("body",);
    expect(res.manifest.poses?.idle,).toBeDefined();
    expect(res.manifest.expressions?.happy?.head?.assetId,).toBe("asset-head-happy",);
  });

  test("rejects non-object", () => {
    expect(parseRigManifest(null,).ok,).toBe(false,);
    expect(parseRigManifest("nope",).ok,).toBe(false,);
    expect(parseRigManifest([],).ok,).toBe(false,);
  });

  test("rejects wrong version", () => {
    const res = parseRigManifest({ ...VALID, version: "rig-manifest/v2", },);
    expect(res.ok,).toBe(false,);
    if (res.ok) { return; }
    expect(res.error,).toContain("version",);
  });

  test("rejects missing/invalid baseSize", () => {
    expect(parseRigManifest({ ...VALID, baseSize: null, },).ok,).toBe(false,);
    expect(parseRigManifest({ ...VALID, baseSize: { w: 0, h: 10, }, },).ok,).toBe(false,);
    expect(parseRigManifest({ ...VALID, baseSize: { w: 10, h: -1, }, },).ok,).toBe(false,);
  });

  test("rejects missing parts or bad part shape", () => {
    expect(parseRigManifest({ ...VALID, parts: null, },).ok,).toBe(false,);
    expect(parseRigManifest({ ...VALID, parts: {}, },).ok,).toBe(false,);
    const bad = { ...VALID, parts: [{ id: "x", z: 0, x: 0, y: 0, anchorX: 0, anchorY: 0, },], };
    const res = parseRigManifest(bad,);
    expect(res.ok,).toBe(false,);
    if (res.ok) { return; }
    expect(res.error,).toContain("assetId",);
  });

  test("rejects duplicate part ids", () => {
    const res = parseRigManifest({
      ...VALID,
      parts: [
        { id: "dup", assetId: "a1", z: 0, x: 0, y: 0, anchorX: 0, anchorY: 0, },
        { id: "dup", assetId: "a2", z: 1, x: 0, y: 0, anchorX: 0, anchorY: 0, },
      ],
    },);

    expect(res.ok,).toBe(false,);
    if (res.ok) { return; }
    expect(res.error,).toContain("duplicates",);
  });

  test("rejects poses without idle", () => {
    const res = parseRigManifest({ ...VALID, poses: { wave: {}, }, },);
    expect(res.ok,).toBe(false,);
    if (res.ok) { return; }
    expect(res.error,).toContain("idle",);
  });

  test("rejects invalid expression override", () => {
    const res = parseRigManifest({
      ...VALID,
      expressions: { happy: { head: { visible: "yes", }, }, },
    },);

    expect(res.ok,).toBe(false,);
    if (res.ok) { return; }
    expect(res.error,).toContain("visible",);
  });

  test("accepts manifest without optional fields", () => {
    const res = parseRigManifest({
      version: "rig-manifest/v1",
      baseSize: { w: 512, h: 512, },
      parts: [{ id: "only", assetId: "a1", z: 0, x: 0, y: 0, anchorX: 0.5, anchorY: 1, },],
    },);

    expect(res.ok,).toBe(true,);
  });

  test("rejects baseSize dimensions above cap", () => {
    const res = parseRigManifest({ ...VALID, baseSize: { w: MAX_RIG_BASE_DIMENSION + 1, h: 1, }, },);
    expect(res.ok,).toBe(false,);
    if (res.ok) { return; }
    expect(res.error,).toContain(String(MAX_RIG_BASE_DIMENSION,),);
  });

  test("accepts baseSize dimensions at cap", () => {
    const res = parseRigManifest({
      ...VALID,
      baseSize: { w: MAX_RIG_BASE_DIMENSION, h: MAX_RIG_BASE_DIMENSION, },
    },);

    expect(res.ok,).toBe(true,);
  });

  test("rejects too many parts", () => {
    const parts = Array.from({ length: MAX_RIG_PARTS + 1, }, (_, i,) => ({
      id: `p${i}`,
      assetId: `a${i}`,
      z: i,
      x: 0,
      y: 0,
      anchorX: 0,
      anchorY: 0,
    }),);

    const res = parseRigManifest({ ...VALID, parts, },);
    expect(res.ok,).toBe(false,);
    if (res.ok) { return; }
    expect(res.error,).toContain("parts",);
  });

  test("rejects too many poses", () => {
    const poses: Record<string, { enabled: Record<string, boolean> }> = {};
    for (let i = 0; i < MAX_RIG_POSES + 1; i++) {
      poses[i === 0 ? "idle" : `pose${i}`] = { enabled: { body: true, }, };
    }

    const res = parseRigManifest({ ...VALID, poses, },);
    expect(res.ok,).toBe(false,);
    if (res.ok) { return; }
    expect(res.error,).toContain("poses",);
  });

  test("rejects too many expressions", () => {
    const expressions: Record<string, Record<string, { visible: boolean }>> = {};
    for (let i = 0; i < MAX_RIG_EXPRESSIONS + 1; i++) {
      expressions[`e${i}`] = { body: { visible: true, }, };
    }

    const res = parseRigManifest({ ...VALID, expressions, },);
    expect(res.ok,).toBe(false,);
    if (res.ok) { return; }
    expect(res.error,).toContain("expressions",);
  });

  test("rejects pose enabled key referencing unknown part", () => {
    const res = parseRigManifest({
      ...VALID,
      poses: { idle: { enabled: { body: true, typo: true, }, }, },
    },);

    expect(res.ok,).toBe(false,);
    if (res.ok) { return; }
    expect(res.error,).toContain("unknown part",);
    expect(res.error,).toContain("typo",);
  });

  test("rejects pose offsets key referencing unknown part", () => {
    const res = parseRigManifest({
      ...VALID,
      poses: { idle: { offsets: { missing: { x: 1, }, }, }, },
    },);

    expect(res.ok,).toBe(false,);
    if (res.ok) { return; }
    expect(res.error,).toContain("unknown part",);
    expect(res.error,).toContain("missing",);
  });

  test("rejects expression key referencing unknown part", () => {
    const res = parseRigManifest({
      ...VALID,
      expressions: { happy: { ghost: { visible: true, }, }, },
    },);

    expect(res.ok,).toBe(false,);
    if (res.ok) { return; }
    expect(res.error,).toContain("unknown part",);
    expect(res.error,).toContain("ghost",);
  });

  test("preserves unknown metadata keys for forward compat", () => {
    const res = parseRigManifest({
      ...VALID,
      metadata: { author: "test", custom: { nested: true, }, schemaHint: 2, },
    },);

    expect(res.ok,).toBe(true,);
    if (!res.ok) { return; }
    expect(res.manifest.metadata?.custom,).toEqual({ nested: true, },);
    expect(res.manifest.metadata?.schemaHint,).toBe(2,);
  });

  test("preserves unknown pose keys for forward compat", () => {
    const res = parseRigManifest({
      ...VALID,
      poses: { idle: { enabled: { body: true, }, transition: "ease", }, },
    },);

    expect(res.ok,).toBe(true,);
    if (!res.ok) { return; }
    expect((res.manifest.poses?.idle as Record<string, unknown>)["transition"],).toBe("ease",);
  });
});

describe("sortRigPartsForDraw", () => {
  test("sorts parts by z then original order", () => {
    const res = parseRigManifest({
      version: "rig-manifest/v1",
      baseSize: { w: 10, h: 10, },
      parts: [
        { id: "top", assetId: "a3", z: 10, x: 0, y: 0, anchorX: 0, anchorY: 0, },
        { id: "mid-b", assetId: "a2b", z: 5, x: 0, y: 0, anchorX: 0, anchorY: 0, },
        { id: "mid-a", assetId: "a2a", z: 5, x: 0, y: 0, anchorX: 0, anchorY: 0, },
        { id: "bottom", assetId: "a1", z: 0, x: 0, y: 0, anchorX: 0, anchorY: 0, },
      ],
    },);

    expect(res.ok,).toBe(true,);
    if (!res.ok) { return; }
    expect(sortRigPartsForDraw(res.manifest,).map((p,) => p.id),).toEqual(["bottom", "mid-b", "mid-a", "top",],);
  });
});
