// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Grid <-> world transform: exact inverse pair plus fail-closed parsing. */
import { expect, test, } from "bun:test";
import { cellToWorld, parseGridTransform, worldToCell, } from "./grid-transform";

test("cell <-> world round-trips through the same binding", () => {
  const transform = parseGridTransform({ originX: -4, originY: 10, cellSize: 0.5, },);
  expect(transform,).not.toBeNull();
  const world = cellToWorld(transform!, 6, 3,);
  expect(world,).toEqual({ x: -1, y: 11.5, },);
  expect(worldToCell(transform!, world.x, world.y,),).toEqual({ x: 6, y: 3, },);
});

test("malformed bindings fail closed", () => {
  for (
    const input of [
      null,
      undefined,
      {},
      { originX: 0, originY: 0, },
      { originX: 0, originY: 0, cellSize: 0, },
      { originX: 0, originY: 0, cellSize: -2, },
      { originX: Number.NaN, originY: 0, cellSize: 1, },
      { originX: 0, originY: Number.POSITIVE_INFINITY, cellSize: 1, },
      { originX: "0", originY: 0, cellSize: 1, },
      { originX: 0, originY: 0, cellSize: Number.NaN, },
    ]
  ) {
    expect(parseGridTransform(input,),).toBeNull();
  }
});
