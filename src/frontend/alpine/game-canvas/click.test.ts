// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { expect, test, } from "bun:test";
import { pointerToPixels, resolveAt, } from "./click";

const state = {
  grid: { width: 10, height: 8, },
  entities: [{ id: "e1", name: "Aria", kind: "pc", x: 2, y: 3, },],
};

function stubCanvas(): HTMLCanvasElement {
  return {
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 480, height: 384, }) as DOMRect,
    clientWidth: 480,
    clientHeight: 384,
  } as unknown as HTMLCanvasElement;
}

test("pointerToPixels maps a client point into drawn space", () => {
  const { px, py, } = pointerToPixels(state as never, stubCanvas(), 48, { clientX: 10, clientY: 20, } as MouseEvent,);
  expect(px,).toBe(0,);
  expect(py,).toBe(0,);
});

test("resolveAt hits the token center and falls back to the clicked cell", () => {
  const hit = resolveAt(state as never, 2.5 * 48, 3.5 * 48, 48,);
  expect(hit.entity?.id,).toBe("e1",);
  expect([hit.cellX, hit.cellY,],).toEqual([2, 3,],);

  const miss = resolveAt(state as never, 0.5 * 48, 0.5 * 48, 48,);
  expect(miss.entity,).toBeNull();
  expect([miss.cellX, miss.cellY,],).toEqual([0, 0,],);
});
