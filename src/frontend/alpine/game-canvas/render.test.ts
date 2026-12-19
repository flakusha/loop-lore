// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for frontend/alpine/game-canvas/render.ts — layout measurement and
 * the single render pass, all against stub canvas/context objects (no DOM).
 */
import { afterEach, describe, expect, test, } from "bun:test";
import type { GameStateBody, } from "./draw";
import { canvasBorders, containerWidth, MAX_RENDER_CELLS, renderScene, } from "./render";

/** Recorded 2D-context calls a test asserts on. */
interface CtxCalls {
  setTransform: number[][];
  clearRect: number[][];
  fillText: unknown[][];
  fillRect: number[][];
  arc: number[][];
}

function stubFrame() {
  const calls: CtxCalls = { setTransform: [], clearRect: [], fillText: [], fillRect: [], arc: [], };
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
    clientWidth: 300,
    parentElement: null as unknown as { clientWidth: number } | null,
    getContext: () => ctx,
  };

  ctx.canvas = canvas;
  return { canvas, ctx, calls, };
}

function scene(gridWidth = 10, gridHeight = 8,): GameStateBody {
  return {
    messageId: "m1",
    createdAt: "2026-01-01T00:00:00.000Z",
    state: {
      grid: { width: gridWidth, height: gridHeight, },
      entities: [{ id: "e1", name: "Hero", kind: "pc", x: 0, y: 0, },],
      caption: "caption",
    },
    analysis: { movements: [], added: [], removed: [], },
  };
}

function renderPayload(frame: ReturnType<typeof stubFrame>, payload: GameStateBody | null,) {
  renderScene({
    canvas: frame.canvas as unknown as HTMLCanvasElement,
    ctx: frame.ctx as unknown as CanvasRenderingContext2D,
    payload,
    zones: [],
    selectedId: null,
    cell: 32,
    dpr: 1,
    maxWidth: 320,
  },);
}

const styleDescriptor = Object.getOwnPropertyDescriptor(globalThis, "getComputedStyle",);

afterEach(() => {
  if (styleDescriptor) {
    Object.defineProperty(globalThis, "getComputedStyle", styleDescriptor,);
  } else {
    delete (globalThis as Record<string, unknown>).getComputedStyle;
  }
},);

describe("MAX_RENDER_CELLS", () => {
  test("caps the rendered grid at a sane positive bound", () => {
    expect(MAX_RENDER_CELLS,).toBe(64,);
  });
});

describe("canvasBorders", () => {
  test("is zero outside a browser", () => {
    delete (globalThis as Record<string, unknown>).getComputedStyle;
    const frame = stubFrame();
    expect(canvasBorders(frame.canvas as unknown as HTMLCanvasElement,),).toEqual({ left: 0, right: 0, top: 0, },);
  });

  test("parses the computed border widths", () => {
    Object.defineProperty(globalThis, "getComputedStyle", {
      value: () => ({ borderLeftWidth: "2px", borderRightWidth: "3px", borderTopWidth: "1px", }),
      configurable: true,
      writable: true,
    },);

    const frame = stubFrame();
    expect(canvasBorders(frame.canvas as unknown as HTMLCanvasElement,),).toEqual({ left: 2, right: 3, top: 1, },);
  });

  test("treats missing widths as zero", () => {
    Object.defineProperty(globalThis, "getComputedStyle", {
      value: () => ({}),
      configurable: true,
      writable: true,
    },);

    const frame = stubFrame();
    expect(canvasBorders(frame.canvas as unknown as HTMLCanvasElement,),).toEqual({ left: 0, right: 0, top: 0, },);
  });
});

describe("containerWidth", () => {
  test("uses the parent width minus the canvas borders", () => {
    Object.defineProperty(globalThis, "getComputedStyle", {
      value: () => ({ borderLeftWidth: "2px", borderRightWidth: "3px", borderTopWidth: "0px", }),
      configurable: true,
      writable: true,
    },);

    const frame = stubFrame();
    frame.canvas.parentElement = { clientWidth: 300, };
    expect(containerWidth(frame.canvas as unknown as HTMLCanvasElement,),).toBe(295,);
  });

  test("falls back to the root width without a sized parent", () => {
    delete (globalThis as Record<string, unknown>).getComputedStyle;
    const frame = stubFrame();
    frame.canvas.clientWidth = 0;
    expect(containerWidth(frame.canvas as unknown as HTMLCanvasElement, 200,),).toBe(200,);
  });

  test("never drops below one pixel", () => {
    delete (globalThis as Record<string, unknown>).getComputedStyle;
    const frame = stubFrame();
    frame.canvas.clientWidth = 0;
    expect(containerWidth(frame.canvas as unknown as HTMLCanvasElement,),).toBe(1,);
  });
});

describe("renderScene", () => {
  test("draws the placeholder without state", () => {
    const frame = stubFrame();
    renderPayload(frame, null,);
    expect(frame.calls.fillText.length,).toBeGreaterThan(0,);
    expect(String(frame.calls.fillText[0]?.[0] ?? "",),).toContain("No scene state yet",);
  });

  test("draws entity tokens for a plain scene", () => {
    const frame = stubFrame();
    renderPayload(frame, scene(),);
    expect(frame.calls.arc.length,).toBeGreaterThan(0,);
  });

  test("shows an explicit state for a bound map past the render cap", () => {
    const frame = stubFrame();
    const payload = scene(MAX_RENDER_CELLS + 1, MAX_RENDER_CELLS + 1,);
    payload.state.originX = 0;
    payload.state.originY = 0;
    payload.state.cellSize = 1;
    renderPayload(frame, payload,);
    const messages = frame.calls.fillText.map((args,) => String(args[0] ?? "",));
    expect(messages.some((message,) => message.includes("too large",)),).toBe(true,);
  });
});
