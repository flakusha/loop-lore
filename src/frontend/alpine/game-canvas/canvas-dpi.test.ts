// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Hi-DPI canvas: the backing store is sized in device pixels while the
 *  layout and hit-testing stay in CSS pixels, and a resize redraws. */

import { afterEach, beforeEach, expect, mock, test as bunTest, } from "bun:test";
import { ISOLATED, } from "../../../test-utils/isolate-only";
import type { GameStateBody, } from "./draw";
import type { GameCanvasComponent, } from "./index";

// ISOLATED-only: mock.module doubles are process-global; outside per-file
// isolation this suite skips instead of poisoning later files.
const test = bunTest.skipIf(!ISOLATED,);

const apiFetchMock = mock(async (_url: string, _init?: RequestInit,) => new Response(null, { status: 404, },));

if (ISOLATED) {
  mock.module("../htmx", () => ({ apiFetch: apiFetchMock, }),);
  mock.module("../story-state/derived", () => ({ activeChatId: () => "chat-1", toast: () => {}, }),);
}

// A static import would evaluate the module before these mock.module registrations.
await import("./index");
const factory = globalThis as unknown as { gameCanvas: () => GameCanvasComponent };

interface CtxCall {
  name: string;
  args: unknown[];
}

class FakeCtx {
  canvas!: FakeCanvas;
  calls: CtxCall[] = [];
  lineWidth = 1;
  strokeStyle = "";
  fillStyle = "";
  font = "";
  textAlign = "";
  stroke() {
    this.calls.push({ name: "stroke", args: [], },);
  }
  fill() {
    this.calls.push({ name: "fill", args: [], },);
  }
  beginPath() {
    this.calls.push({ name: "beginPath", args: [], },);
  }
  closePath() {
    this.calls.push({ name: "closePath", args: [], },);
  }
  moveTo(...args: number[]) {
    this.calls.push({ name: "moveTo", args, },);
  }
  lineTo(...args: number[]) {
    this.calls.push({ name: "lineTo", args, },);
  }
  arc(...args: number[]) {
    this.calls.push({ name: "arc", args, },);
  }
  clearRect(...args: number[]) {
    this.calls.push({ name: "clearRect", args, },);
  }
  fillText(...args: unknown[]) {
    this.calls.push({ name: "fillText", args, },);
  }
  setTransform(...args: number[]) {
    this.calls.push({ name: "setTransform", args, },);
  }
}

class FakeCanvas {
  width = 0;
  height = 0;
  style: { width?: string; height?: string } = {};
  /** CSS scale factor applied by the layout (e.g. max-width: 100%). */
  cssScale = 1;
  /** Layout width: the explicit style width once the canvas has been sized. */
  get clientWidth() {
    // eslint-disable-next-line no-restricted-syntax -- mock mirrors draw.ts `${n}px` style writes; strict helpers reject the suffix.
    return (Number.parseFloat(this.style.width ?? "",) || 640) * this.cssScale;
  }
  get clientHeight() {
    // eslint-disable-next-line no-restricted-syntax -- mock mirrors draw.ts `${n}px` style writes; strict helpers reject the suffix.
    return (Number.parseFloat(this.style.height ?? "",) || 640) * this.cssScale;
  }
  parentElement: FakeCanvas | null = null;
  ctx = new FakeCtx();
  constructor() {
    this.ctx.canvas = this;
  }
  getContext(kind: string,) {
    return kind === "2d" ? this.ctx : null;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: this.clientWidth, height: this.clientWidth, };
  }
}

class FakeRoot {
  clientWidth = 640;
  canvas = new FakeCanvas();
  querySelector(_selector: string,) {
    return this.canvas;
  }
}

interface FakeObserver {
  observed: Element[];
  disconnected: boolean;
  trigger: () => void;
}

const observers: FakeObserver[] = [];

class FakeResizeObserver {
  private readonly target: FakeObserver;
  constructor(callback: () => void,) {
    this.target = {
      observed: [],
      disconnected: false,
      trigger: () => callback(),
    };

    observers.push(this.target,);
  }
  observe(el: Element,) {
    this.target.observed.push(el,);
  }
  disconnect() {
    this.target.disconnected = true;
  }
}

const originalDocument = globalThis.document;
const originalResizeObserver = globalThis.ResizeObserver;
const originalMutationObserver = (globalThis as Record<string, unknown>).MutationObserver;
const originalDpr = globalThis.devicePixelRatio;

const PAYLOAD: GameStateBody = {
  messageId: "m1",
  createdAt: "2026-12-05T00:00:00Z",
  state: {
    grid: { width: 10, height: 10, },
    entities: [{ id: "e1", name: "Hero", kind: "pc", x: 2, y: 3, },],
  },
  analysis: { movements: [], added: [], removed: [], },
};

function setDpr(value: number,): void {
  Object.defineProperty(globalThis, "devicePixelRatio", { value, configurable: true, writable: true, },);
}

/** Init the component (captures $el), load a scene with one token and draw it. */
async function mountedComponent(root: FakeRoot,): Promise<GameCanvasComponent> {
  const component = factory.gameCanvas();
  (component as unknown as { $el: FakeRoot }).$el = root;
  await component.init();
  component.gameState = PAYLOAD;
  component._draw();
  return component;
}

beforeEach(() => {
  observers.length = 0;
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
  // The merged teardown also self-observes for htmx swaps; stub the observer
  // (absent in the isolate env) so init reaches the canvas-specific paths.
  (globalThis as Record<string, unknown>).MutationObserver = class {
    observe() {}
    disconnect() {}
  };

  globalThis.document = { addEventListener() {}, removeEventListener() {}, } as unknown as Document;
},);

afterEach(() => {
  globalThis.document = originalDocument;
  globalThis.ResizeObserver = originalResizeObserver;
  (globalThis as Record<string, unknown>).MutationObserver = originalMutationObserver;
  setDpr(originalDpr,);
},);

for (const dpr of [1, 2,]) {
  test(`dpr=${dpr}: the backing store is device-sized, the layout stays in CSS px`, async () => {
    setDpr(dpr,);
    const root = new FakeRoot();
    const component = await mountedComponent(root,);

    component._draw();

    const canvas = root.canvas;
    // Cell = floor(640 / 10) clamped to 48 -> 10 cells of 48 CSS px.
    expect(canvas.style.width,).toBe("480px",);
    expect(canvas.style.height,).toBe("480px",);
    expect(canvas.width,).toBe(480 * dpr,);
    expect(canvas.height,).toBe(480 * dpr,);
    expect(canvas.ctx.calls.filter((c,) => c.name === "setTransform").at(-1,)?.args,).toEqual([dpr, 0, 0, dpr, 0, 0,],);
    // Grid lines stay 1 CSS px wide regardless of the device pixel ratio.
    expect(canvas.ctx.lineWidth,).toBe(1,);
    // Labels are placed in CSS pixels; the transform does the scaling.
    const label = canvas.ctx.calls.filter((c,) => c.name === "fillText").at(-1,);
    expect(label?.args[1],).toBe(2.5 * 48,);
    component.destroy();
  });

  test(`dpr=${dpr}: a click within half a cell selects the token`, async () => {
    setDpr(dpr,);
    const root = new FakeRoot();
    const component = await mountedComponent(root,);

    component.onCanvasClick({ clientX: 2.5 * 48 + 10, clientY: 3.5 * 48 + 5, } as MouseEvent,);

    expect(component.selected?.id,).toBe("e1",);

    component.onCanvasClick({ clientX: 2.5 * 48 + 30, clientY: 3.5 * 48, } as MouseEvent,);
    expect(component.selected,).toBeNull();
    component.destroy();
  });
}

test("a CSS-scaled canvas still hits the token under the pointer", async () => {
  const root = new FakeRoot();
  const component = await mountedComponent(root,);
  // The stylesheet caps the canvas with max-width: 100%, so the browser may
  // render it smaller than the drawn grid.
  root.canvas.cssScale = 0.5;

  component.onCanvasClick({ clientX: 2.5 * 48 * 0.5, clientY: 3.5 * 48 * 0.5, } as MouseEvent,);

  expect(component.selected?.id,).toBe("e1",);
  component.destroy();
});

test("a container resize redraws and the observer is released on destroy", async () => {
  const root = new FakeRoot();
  const component = await mountedComponent(root,);

  const observer = observers.at(-1,);
  expect(observer?.observed.length,).toBe(1,);
  const before = root.canvas.ctx.calls.length;

  observer?.trigger();
  await new Promise((resolve,) => globalThis.setTimeout(resolve, 0,));

  expect(root.canvas.ctx.calls.length,).toBeGreaterThan(before,);

  component.destroy();
  expect(observer?.disconnected,).toBe(true,);
});

test("keyboard selection uses the same CSS-pixel geometry under DPR and CSS scaling", async () => {
  const root = new FakeRoot();
  const component = await mountedComponent(root,);
  root.canvas.cssScale = 0.5;

  component.cycleToken(1,);
  component.onCanvasKeydown({
    key: "Enter",
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    preventDefault() {},
  } as unknown as KeyboardEvent,);

  expect(component.selected?.id,).toBe("e1",);
  component.destroy();
});
