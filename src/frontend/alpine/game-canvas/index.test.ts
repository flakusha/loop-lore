// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Lifecycle regression for the in-chat canvas: no poll/listener leak across
 *  htmx swaps, no stale fetch/draw, and canvas lookup scoped to Alpine $el. */

import { afterEach, beforeEach, expect, mock, test, } from "bun:test";
import type { GameCanvasComponent, } from "./index";

const apiFetchMock = mock(async (_url: string, _init?: RequestInit,) => new Response(null, { status: 404, },));
const drawPlaceholderMock = mock((_canvas: unknown, _ctx: unknown,) => {},);
const drawSceneMock = mock(() => {},);

mock.module("../htmx", () => ({ apiFetch: apiFetchMock, }),);
mock.module("../story-state/derived", () => ({ activeChatId: () => "chat-1", }),);
mock.module("./draw", () => ({
  drawPlaceholder: drawPlaceholderMock,
  drawScene: drawSceneMock,
}),);

// A static import would evaluate the module before these mock.module registrations.
const { destroyGameCanvasRoots, GAME_CANVAS_ROOT_SELECTOR, } = await import("./index");
const factory = globalThis as unknown as { gameCanvas: () => GameCanvasComponent };

class FakeCanvas {
  clientWidth = 640;
  getContextCalls = 0;
  getContext(kind: string,) {
    this.getContextCalls += 1;
    return kind === "2d" ? {} : null;
  }
}

class FakeRoot {
  readonly canvas = new FakeCanvas();
  readonly canvasRoots: FakeRoot[] = [];
  isCanvasRoot = false;
  querySelector(selector: string,) {
    return selector === "canvas[data-testid='game-canvas-grid']" ? this.canvas : null;
  }
  querySelectorAll(selector: string,) {
    return selector === GAME_CANVAS_ROOT_SELECTOR ? this.canvasRoots : [];
  }
  matches(selector: string,) {
    return this.isCanvasRoot && selector === GAME_CANVAS_ROOT_SELECTOR;
  }
}

const docListeners = new Map<string, Set<() => void>>();
const fakeDocument = {
  visibilityState: "visible",
  addEventListener(type: string, fn: () => void,) {
    let set = docListeners.get(type,);
    if (!set) {
      set = new Set();
      docListeners.set(type, set,);
    }

    set.add(fn,);
  },
  removeEventListener(type: string, fn: () => void,) {
    docListeners.get(type,)?.delete(fn,);
  },
  querySelector() {
    return null;
  },
};

const alpineData = new Map<unknown, Record<string, unknown>>();
const destroyedElements: unknown[] = [];
const liveIntervals = new Map<number, () => void>();
let nextTimerId = 1;

const originalDocument = globalThis.document;
const originalAlpine = globalThis.Alpine;
const originalSetInterval = globalThis.setInterval;
const originalClearInterval = globalThis.clearInterval;
const originalMutationObserver = (globalThis as Record<string, unknown>).MutationObserver;

function makeComponent(root: FakeRoot,): GameCanvasComponent {
  const component = factory.gameCanvas();
  // Alpine injects $el on the component proxy; a fake root stands in here.
  const alpineThis = component as unknown as { $el: FakeRoot };
  alpineThis.$el = root;
  return component;
}

beforeEach(() => {
  apiFetchMock.mockClear();
  apiFetchMock.mockImplementation(async () => new Response(null, { status: 404, },));
  drawPlaceholderMock.mockClear();
  drawSceneMock.mockClear();
  docListeners.clear();
  liveIntervals.clear();
  destroyedElements.length = 0;
  alpineData.clear();
  nextTimerId = 1;

  globalThis.document = fakeDocument as unknown as Document;
  globalThis.Alpine = {
    $data: (el: unknown,) => alpineData.get(el,) as Record<string, unknown>,
    destroy: (el: unknown,) => {
      destroyedElements.push(el,);
    },
  } as unknown as typeof Alpine;

  globalThis.setInterval = ((fn: () => void,) => {
    const id = nextTimerId;
    nextTimerId += 1;
    liveIntervals.set(id, fn,);
    return id;
  }) as unknown as typeof setInterval;

  globalThis.clearInterval = ((id: number,) => {
    liveIntervals.delete(id,);
  }) as unknown as typeof clearInterval;

  // Union teardown also self-observes for htmx swaps; the stub keeps init
  // total (bun has no native MutationObserver in the isolate env).
  (globalThis as Record<string, unknown>).MutationObserver = class {
    observe() {}
    disconnect() {}
  };
},);

afterEach(() => {
  globalThis.document = originalDocument;
  globalThis.Alpine = originalAlpine;
  globalThis.setInterval = originalSetInterval;
  globalThis.clearInterval = originalClearInterval;
  (globalThis as Record<string, unknown>).MutationObserver = originalMutationObserver;
},);

test("a swap leaves one visibility listener and one interval, scoped to the new canvas", async () => {
  const oldRoot = new FakeRoot();
  const newRoot = new FakeRoot();
  const old = makeComponent(oldRoot,);
  const fresh = makeComponent(newRoot,);
  await Promise.all([old.init(), fresh.init(),],);

  expect(docListeners.get("visibilitychange",)?.size,).toBe(2,);
  expect(liveIntervals.size,).toBe(2,);
  expect(drawPlaceholderMock.mock.calls.map((c,) => c[0]),).toEqual([oldRoot.canvas, newRoot.canvas,],);

  const departing = new FakeRoot();
  departing.canvasRoots.push(oldRoot,);
  alpineData.set(oldRoot, old as unknown as Record<string, unknown>,);
  destroyGameCanvasRoots(departing as unknown as HTMLElement,);

  expect(docListeners.get("visibilitychange",)?.size,).toBe(1,);
  expect(liveIntervals.size,).toBe(1,);
  expect(destroyedElements,).toEqual([oldRoot,],);

  const survivor = [...liveIntervals.values(),][0]!;
  survivor();
  await Promise.resolve();
  await Promise.resolve();
  expect(apiFetchMock.mock.calls.length,).toBe(3,);
  expect(drawPlaceholderMock.mock.calls.length,).toBe(3,);
  expect(drawPlaceholderMock.mock.calls.at(-1,)?.[0],).toBe(newRoot.canvas,);
});

test("a destroyed component drops an in-flight response and never draws", async () => {
  const deferred = Promise.withResolvers<Response>();
  apiFetchMock.mockImplementation(() => deferred.promise);

  const component = makeComponent(new FakeRoot(),);
  const pending = component.init();
  component.destroy();
  deferred.resolve(new Response(null, { status: 404, },),);
  await pending;

  expect(apiFetchMock.mock.calls.length,).toBe(1,);
  expect(drawPlaceholderMock.mock.calls.length,).toBe(0,);
  expect(docListeners.get("visibilitychange",)?.size ?? 0,).toBe(0,);
  expect(liveIntervals.size,).toBe(0,);
});

test("teardown touches canvas roots only, including the root itself", () => {
  const canvasRoot = new FakeRoot();
  canvasRoot.isCanvasRoot = true;
  const unrelated = new FakeRoot();
  const canvasDestroy = mock(() => {},);
  const unrelatedDestroy = mock(() => {},);
  alpineData.set(canvasRoot, { destroy: canvasDestroy, },);
  alpineData.set(unrelated, { destroy: unrelatedDestroy, },);

  destroyGameCanvasRoots(canvasRoot as unknown as HTMLElement,);

  expect(canvasDestroy,).toHaveBeenCalledTimes(1,);
  expect(unrelatedDestroy,).toHaveBeenCalledTimes(0,);
  expect(destroyedElements,).toEqual([canvasRoot,],);
});
