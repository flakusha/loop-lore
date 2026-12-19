// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Face-anchor reply parsing: JSON embedded in prose, clamping, and the
 * null/no-face contract. Pure function, no model or network.
 */
import { describe, expect, test, } from "bun:test";
import { parseFaceAnchorReply, } from "./face-anchor";

describe("parseFaceAnchorReply", () => {
  test("extracts an embedded JSON object", () => {
    expect(parseFaceAnchorReply('Sure: {"x": 0.25, "y": 0.75}',),).toEqual({
      x: 0.25,
      y: 0.75,
      source: "vision-model",
    },);
  });

  test("clamps out-of-range coordinates", () => {
    expect(parseFaceAnchorReply('{"x": -1, "y": 2}',),).toEqual({ x: 0, y: 1, source: "vision-model", },);
  });

  test("rejects a no-face reply", () => {
    expect(parseFaceAnchorReply('{"x": null, "y": null}',),).toBeNull();
  });

  test("rejects malformed or non-finite values", () => {
    expect(parseFaceAnchorReply("no json here",),).toBeNull();
    expect(parseFaceAnchorReply('{"x": "0.5", "y": 0.5}',),).toBeNull();
    expect(parseFaceAnchorReply("{not json}",),).toBeNull();
  });
});
