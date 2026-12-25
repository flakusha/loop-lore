// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors:

/**
 * Tests for frontend/alpine/game-canvas/draw.ts — devicePixelRatio-aware
 * backing store with a fixed CSS-px layout
 * (BUG-hi-dpi-resize-breaks-canvas-hit-testing).
 *
 * No DOM needed: drawScene/drawPlaceholder are pure functions over a 2D
 * context, so both run against stub canvas/context objects.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { drawPlaceholder, drawScene, type GameStateBody, } from "./draw";

type Globals = Record<string, unknown>;

/** Recorded 2D-context calls a test asserts on. */
interface CtxCalls {
  setTransform: number[][];
  clearRect: number[][];
  fillText: unknown[][];
  fillRect: number[][];
  arc: number[][];
  drawImage: unknown[][];
  order: string[];
}

/** Canvas stub: real width/height attrs plus a CSS-px style box. */
function stubCanvas() {
  const calls: CtxCalls = {
    setTransform: [],
    clearRect: [],
    fillText: [],
    fillRect: [],
    arc: [],
    drawImage: [],
    order: [],
  };

  const noop = () => undefined;
  const ctx = {
    canvas: null as unknown as { width: number; height: number; style: Record<string, string> },
    setTransform: (...args: number[]) => {
      calls.setTransform.push(args,);
    },
    clearRect: (...args: number[]) => {
      calls.clearRect.push(args,);
    },
    fillText: (...args: unknown[]) => {
      calls.fillText.push(args,);
    },
    fillRect: (...args: number[]) => {
      calls.fillRect.push(args,);
      calls.order.push("fillRect",);
    },
    drawImage: (...args: unknown[]) => {
      calls.drawImage.push(args,);
      calls.order.push("drawImage",);
    },
    strokeRect: noop,
    strokeStyle: "",
    lineWidth: 0,
    fillStyle: "",
    font: "",
    textAlign: "",
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    stroke: noop,
    closePath: noop,
    fill: noop,
    arc: (...args: number[]) => {
      calls.arc.push(args,);
    },
  };

  const canvas = {
    width: 0,
    height: 0,
    style: {} as Record<string, string>,
    getContext: () => ctx,
  };

  ctx.canvas = canvas;
  return { canvas, ctx, calls, };
}

function scene(): GameStateBody["state"] {
  return {
    grid: { width: 10, height: 8, },
    entities: [{ id: "e1", name: "Hero", kind: "pc", x: 0, y: 0, },],
    caption: "caption",
  };
}

const originalDpr = (globalThis as Globals).devicePixelRatio;

afterEach(() => {
  (globalThis as Globals).devicePixelRatio = originalDpr;
},);

describe("drawScene hi-dpi backing store", () => {
  test("scales the raster by devicePixelRatio while keeping CSS size", () => {
    (globalThis as Globals).devicePixelRatio = 2;
    const { canvas, ctx, calls, } = stubCanvas();
    drawScene(ctx as unknown as CanvasRenderingContext2D, scene(), 10, 8, 24, null, 2,);
    expect(canvas.width,).toBe(480,);
    expect(canvas.height,).toBe(384,);
    expect(canvas.style.width,).toBe("240px",);
    expect(canvas.style.height,).toBe("192px",);
    expect(calls.setTransform,).toEqual([[2, 0, 0, 2, 0, 0,],],);
    expect(calls.clearRect[0],).toEqual([0, 0, 240, 192,],);
  });

  test("renders a 1:1 store at dpr 1", () => {
    const { canvas, ctx, calls, } = stubCanvas();
    drawScene(ctx as unknown as CanvasRenderingContext2D, scene(), 10, 8, 24, null, 1,);
    expect(canvas.width,).toBe(240,);
    expect(canvas.height,).toBe(192,);
    expect(calls.setTransform,).toEqual([[1, 0, 0, 1, 0, 0,],],);
  });

  test("draws the caption in CSS px, not backing-store px", () => {
    (globalThis as Globals).devicePixelRatio = 2;
    const { ctx, calls, } = stubCanvas();
    drawScene(ctx as unknown as CanvasRenderingContext2D, scene(), 10, 8, 24, null, 2,);
    expect(calls.fillText.some((args,) => args[0] === "caption" && args[2] === 188),).toBe(true,);
  });
});

describe("drawScene zone layer", () => {
  test("a zone and an entity at the same world coordinates land in the same cell", () => {
    const { ctx, calls, } = stubCanvas();
    const state: GameStateBody["state"] = {
      grid: { width: 10, height: 8, },
      entities: [{ id: "e1", name: "Hero", kind: "pc", x: 2, y: 1, },],
    };

    // origin 0,0 with 2 world tiles per cell: world (4,2) is cell (2,1).
    const layer = {
      zones: [{ id: "z1", name: "Gate", x: 4, y: 2, width: 2, height: 2, locationId: "loc-b", },],
      transform: { originX: 0, originY: 0, cellSize: 2, },
    };

    drawScene(ctx as unknown as CanvasRenderingContext2D, state, 10, 8, 24, null, 1, layer,);

    // Zone rectangle covers cells [2,3) x [1,2) -> 48,24 for 24x24 px.
    expect(calls.fillRect[0],).toEqual([48, 24, 24, 24,],);
    // Token centre of cell (2,1) sits inside that rectangle.
    expect(calls.arc[0]?.slice(0, 2,),).toEqual([60, 36,],);
  });
});

describe("drawScene map tile", () => {
  test("draws a loaded tile below zones across the full CSS box", () => {
    const { ctx, calls, } = stubCanvas();
    const tile = { width: 64, height: 64, } as unknown as CanvasImageSource;
    const layer = {
      zones: [{ id: "z1", name: "Gate", x: 0, y: 0, width: 2, height: 2, locationId: null, },],
      transform: { originX: 0, originY: 0, cellSize: 1, },
    };

    drawScene(ctx as unknown as CanvasRenderingContext2D, scene(), 10, 8, 24, null, 1, layer, tile,);

    expect(calls.drawImage,).toEqual([[tile, 0, 0, 240, 192,],],);
    expect(calls.order[0],).toBe("drawImage",);
    expect(calls.order[1],).toBe("fillRect",);
  });

  test("draws no image when the tile is absent", () => {
    const { ctx, calls, } = stubCanvas();
    drawScene(ctx as unknown as CanvasRenderingContext2D, scene(), 10, 8, 24, null, 1,);

    expect(calls.drawImage,).toEqual([],);
  });
});

describe("drawPlaceholder hi-dpi backing store", () => {
  test("scales the raster while keeping the 320x120 CSS box", () => {
    (globalThis as Globals).devicePixelRatio = 2;
    const { canvas, ctx, calls, } = stubCanvas();
    drawPlaceholder(canvas as unknown as HTMLCanvasElement, ctx as unknown as CanvasRenderingContext2D, 2,);
    expect(canvas.width,).toBe(640,);
    expect(canvas.height,).toBe(240,);
    expect(canvas.style.width,).toBe("320px",);
    expect(canvas.style.height,).toBe("120px",);
    expect(calls.setTransform,).toEqual([[2, 0, 0, 2, 0, 0,],],);
  });
});
