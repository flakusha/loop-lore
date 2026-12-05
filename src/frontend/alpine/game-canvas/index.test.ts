// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors:

/**
 * Tests for frontend/alpine/game-canvas/index.ts — htmx-swap self-teardown
 * (BUG-game-canvas-leaks-poll-after-htmx-swap) and CSS-px click math under
 * devicePixelRatio scaling.
 *
 * ISOLATED-only: mock.module is process-global and poisons later files
 * `../htmx` imports without --isolate (cross-file contamination).
 */
import { afterEach, beforeEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../../test-utils/isolate-only";

// ISOLATED-only: mock.module is process-global and poisons later files
// `../htmx` imports without --isolate (cross-file contamination).
if (ISOLATED) {
  mock.module("../htmx", () => ({
    apiFetch: () => {
      throw new Error("unexpected apiFetch in game-canvas test",);
    },
  }),);
}

// eslint-disable-next-line import/first
import type { GameCanvasComponent, } from "./index";
// eslint-disable-next-line import/first
import type { GameStateBody, } from "./draw";
// eslint-disable-next-line import/first
import "./index";

type Globals = Record<string, unknown>;

const globals = globalThis as Globals;

function gameCanvas(): GameCanvasComponent {
  return (globals.gameCanvas as () => GameCanvasComponent)();
}

/** Noop 2D context for _draw passes (assertions live on the canvas stub). */
function stubContext(canvas: { width: number; height: number; style: Record<string, string> },) {
  const noop = () => undefined;
  return {
    canvas,
    setTransform: noop,
    clearRect: noop,
    fillText: noop,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    stroke: noop,
    closePath: noop,
    fill: noop,
    arc: noop,
    strokeStyle: "",
    lineWidth: 0,
    fillStyle: "",
    font: "",
    textAlign: "",
  };
}

/** Canvas element stub: CSS-px client box plus a mutable raster. */
function stubCanvasElement() {
  const canvas = {
    width: 0,
    height: 0,
    style: {} as Record<string, string>,
    clientWidth: 240,
    getBoundingClientRect: () => ({ left: 0, top: 0, }),
    getContext: () => stubContext(canvas,),
  };

  return canvas;
}

function state10x8(): GameStateBody {
  return {
    messageId: "m1",
    createdAt: "2026-01-01T00:00:00Z",
    state: {
      grid: { width: 10, height: 8, },
      entities: [{ id: "e1", name: "Hero", kind: "pc", x: 0, y: 0, },],
    },
    analysis: { movements: [], added: [], removed: [], },
  };
}

let canvasEl: ReturnType<typeof stubCanvasElement>;
let canvasPresent: boolean;
let observerCallbacks: Array<() => void>;
let observerDisconnects: number;
let activeTimers: Set<number>;
let nextTimerId: number;
let removedTypes: string[];
const originalDocument = globals.document;
const originalObserver = globals.MutationObserver;
const originalSetInterval = globals.setInterval;
const originalClearInterval = globals.clearInterval;

beforeEach(() => {
  canvasEl = stubCanvasElement();
  canvasPresent = true;
  observerCallbacks = [];
  observerDisconnects = 0;
  activeTimers = new Set();
  nextTimerId = 0;
  removedTypes = [];
  globals.document = {
    visibilityState: "visible",
    body: {},
    addEventListener: () => undefined,
    removeEventListener: (type: string,) => {
      removedTypes.push(type,);
    },
    contains: (el: unknown,) => el === canvasEl && canvasPresent,
    querySelector: (sel: string,) => (typeof sel === "string" && sel.includes("game-canvas",) && canvasPresent
      ? canvasEl
      : null),
  } as unknown as Document;

  globals.MutationObserver = class {
    constructor(callback: () => void,) {
      observerCallbacks.push(callback,);
    }
    observe() {/* target/opts are the live body; nothing to record */}
    disconnect() {
      observerDisconnects += 1;
    }
  };

  globals.setInterval = (() => {
    nextTimerId += 1;
    activeTimers.add(nextTimerId,);
    return nextTimerId;
  }) as unknown as typeof setInterval;

  globals.clearInterval = ((id: number,) => {
    activeTimers.delete(id,);
  }) as unknown as typeof clearInterval;
},);

afterEach(() => {
  globals.document = originalDocument;
  globals.MutationObserver = originalObserver;
  globals.setInterval = originalSetInterval;
  globals.clearInterval = originalClearInterval;
},);

describeOrSkip("gameCanvas htmx-swap self-teardown", () => {
  test("destroy without init is safe", () => {
    expect(() => gameCanvas().destroy()).not.toThrow();
  });

  test("removing the canvas drops the poll loop and the observer", async () => {
    const component = gameCanvas();
    await component.init();
    expect(observerCallbacks.length,).toBe(1,);
    expect(activeTimers.size,).toBe(1,);
    // htmx swap drops the partial: the observer fires and destroy() runs.
    canvasPresent = false;
    observerCallbacks[0]?.();
    expect(activeTimers.size,).toBe(0,);
    expect(removedTypes,).toContain("visibilitychange",);
    expect(observerDisconnects,).toBe(1,);
  });

  test("destroy disconnects the observer exactly once", async () => {
    const component = gameCanvas();
    await component.init();
    component.destroy();
    expect(observerDisconnects,).toBe(1,);
    expect(activeTimers.size,).toBe(0,);
    expect(() => component.destroy()).not.toThrow();
    expect(observerDisconnects,).toBe(1,);
  });
},);

describeOrSkip("gameCanvas CSS-px click math", () => {
  test("resolves entities in CSS px while the raster scales", () => {
    const component = gameCanvas();
    component.gameState = state10x8();
    // Entity (0,0) centers at CSS px (12,12) for a 24px cell — dpr only
    // scales the backing store, never this math.
    component.onCanvasClick({ clientX: 12, clientY: 12, } as MouseEvent,);
    expect(component.selected?.id,).toBe("e1",);
    component.onCanvasClick({ clientX: 200, clientY: 100, } as MouseEvent,);
    expect(component.selected,).toBeNull();
  });
},);
