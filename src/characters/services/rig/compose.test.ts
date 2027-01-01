// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { parseRigManifest, resolveRigParts, } from "./index";

const MANIFEST = {
  version: "rig-manifest/v1",
  baseSize: { w: 512, h: 512, },
  parts: [
    { id: "body", assetId: "a-body", z: 0, x: 0, y: 0, anchorX: 0.5, anchorY: 1, enabled: true, },
    { id: "face", assetId: "a-face", z: 10, x: 1, y: 2, anchorX: 0.5, anchorY: 0.9, },
    { id: "eyes", assetId: "a-eyes", z: 20, x: 3, y: 4, anchorX: 0.5, anchorY: 0.9, },
  ],
  poses: {
    idle: { enabled: { body: true, face: true, eyes: true, }, offsets: { face: { y: -2, }, }, },
    blink: { enabled: { body: true, face: true, eyes: false, }, },
  },
  expressions: {
    happy: { face: { assetId: "a-face-happy", x: 9, y: 8, }, eyes: { visible: true, }, },
    hiddenEyes: { eyes: { visible: false, }, },
  },
};

function mustParse() {
  const res = parseRigManifest(MANIFEST,);
  expect(res.ok,).toBe(true,);
  if (!res.ok) { throw new Error(res.error,); }
  return res.manifest;
}

describe("resolveRigParts", () => {
  test("applies pose disable and pose offsets", () => {
    const parts = resolveRigParts(mustParse(), { pose: "blink", },);
    expect(parts.map((p,) => p.id),).toEqual(["body", "face",],);
    expect(parts.find((p,) => p.id === "face")?.y,).toBe(2,);
  });

  test("applies pose offsets when part remains enabled", () => {
    const parts = resolveRigParts(mustParse(), { pose: "idle", },);
    expect(parts.find((p,) => p.id === "face"),).toMatchObject({ x: 1, y: 0, },);
  });

  test("applies expression asset swap, xy override, and visibility", () => {
    const parts = resolveRigParts(mustParse(), { expression: "happy", },);
    expect(parts.find((p,) => p.id === "face"),).toMatchObject({
      assetId: "a-face-happy",
      x: 9,
      y: 8,
    },);

    const hidden = resolveRigParts(mustParse(), { expression: "hiddenEyes", },);
    expect(hidden.map((p,) => p.id),).toEqual(["body", "face",],);
  });

  test("keeps stable draw order (z asc, original order tiebreak)", () => {
    const manifest = mustParse();
    manifest.parts[0]!.z = 30;
    manifest.parts[1]!.z = 10;
    manifest.parts[2]!.z = 10;
    const parts = resolveRigParts(manifest,);
    expect(parts.map((p,) => p.id),).toEqual(["face", "eyes", "body",],);
  });

  test("missing pose/expression falls back safely to base parts", () => {
    const parts = resolveRigParts(mustParse(), { pose: "missing", expression: "nope", },);
    expect(parts.map((p,) => ({ id: p.id, assetId: p.assetId, x: p.x, y: p.y, })),).toEqual([
      { id: "body", assetId: "a-body", x: 0, y: 0, },
      { id: "face", assetId: "a-face", x: 1, y: 2, },
      { id: "eyes", assetId: "a-eyes", x: 3, y: 4, },
    ],);
  });
});
