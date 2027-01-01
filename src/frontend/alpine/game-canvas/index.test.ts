// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Lifecycle regression for the in-chat canvas: no poll/listener leak across
 *  htmx swaps, no stale fetch/draw, and canvas lookup scoped to Alpine $el. */

import { afterEach, beforeEach, expect, mock, test as bunTest, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { ISOLATED, } from "../../../test-utils/isolate-only";
import type { GameStateBody, } from "./draw";
import type { GameCanvasComponent, } from "./index";

// Serial + ISOLATED-only: tests swap globalThis document/timers/mocks per
// test, and the mock.module doubles below are process-global — outside
// per-file isolation this suite skips instead of poisoning later files.
const test = bunTest.skipIf(!ISOLATED,).serial;

const apiFetchMock = mock(async (_url: string, _init?: RequestInit,) => new Response(null, { status: 404, },));
const drawPlaceholderMock = mock((_canvas: unknown, _ctx: unknown, ..._rest: unknown[]) => {},);
const drawSceneMock = mock((..._args: unknown[]) => {},);
const toastMock = mock((_message: string, _type?: string,) => {},);

if (ISOLATED) {
  mock.module("../htmx", () => ({ apiFetch: apiFetchMock, }),);
  mock.module("../story-state/derived", () => ({ activeChatId: () => "chat-1", toast: toastMock, }),);
  mock.module("./draw", () => ({
    drawPlaceholder: drawPlaceholderMock,
    drawScene: drawSceneMock,
  }),);
}

// A static import would evaluate the module before these mock.module registrations.
const { destroyGameCanvasRoots, GAME_CANVAS_ROOT_SELECTOR, } = await import("./index");
const factory = globalThis as unknown as { gameCanvas: () => GameCanvasComponent };

class FakeCanvas {
  clientWidth = 640;
  clientHeight = 320;
  getBoundingClientRect() {
    return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight, } as DOMRect;
  }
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
let currentChat: Record<string, unknown> = { id: "chat-1", };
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
  toastMock.mockClear();
  currentChat = { id: "chat-1", };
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
    store: (name: string,) => name === "chat" ? { currentChat, } : undefined,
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

async function makeTokenComponent(x: number,): Promise<GameCanvasComponent> {
  const component = makeComponent(new FakeRoot(),);
  // init() captures $el; without it _canvas() is null and clicks cannot hit.
  await component.init();
  apiFetchMock.mockClear();
  component.gameState = {
    messageId: "m1",
    createdAt: "2026-01-01T00:00:00Z",
    state: {
      grid: { width: 40, height: 20, },
      entities: [{ id: "c1", name: "Open gate", kind: "npc", x, y: 2, },],
    },
    analysis: { movements: [], added: [], removed: [], },
  };

  return component;
}

function clickToken(component: GameCanvasComponent, x: number,): void {
  component.onCanvasClick({ clientX: (x + 0.5) * 16, clientY: 2.5 * 16, } as MouseEvent,);
}

test("a token matching a server choice posts VN select without a travel", async () => {
  const component = await makeTokenComponent(1,);
  apiFetchMock.mockImplementation(async (url: string,) =>
    url.includes("/vn-choices?sceneIndex=",)
      ? Response.json({ choices: [{ id: "c1", text: "Open gate", },], },)
      : Response.json({ ok: true, },)
  );

  clickToken(component, 1,);
  await Bun.sleep(0,);

  const post = apiFetchMock.mock.calls.find(([url, init,],) =>
    url.endsWith("/vn-choices/c1/select",) && init?.method === "POST"
  );

  expect(post,).toBeDefined();
  expect(JSON.parse(String(post?.[1]?.body,),),).toEqual({ choiceId: "c1", },);
  expect(apiFetchMock.mock.calls.some(([url,],) => url.includes("/zone-at",)),).toBe(false,);
  expect(component.selected?.id,).toBe("c1",);
  expect(toastMock.mock.calls.length,).toBe(0,);
});

test("a token resolving a zone posts travel once; a redraw does not repeat it", async () => {
  currentChat = { id: "chat-1", world_id: "w1", current_location_id: "loc-a", };
  const component = await makeTokenComponent(2,);
  apiFetchMock.mockImplementation(async (url: string,) => {
    if (url.includes("/vn-choices?sceneIndex=",)) { return Response.json({ choices: [], },); }
    if (url.endsWith("/maps",)) { return Response.json({ data: [{ id: "map-1", },], },); }
    if (url.includes("/zone-at?",)) { return Response.json({ data: { id: "z1", locationId: "loc-b", }, },); }
    if (url.endsWith("/canvas-scene",)) {
      return Response.json({
        schemaVersion: 1,
        chatId: "chat-1",
        binding: null,
        map: null,
        zones: [],
        state: component.gameState?.state ?? null,
        analysis: component.gameState?.analysis ?? null,
        objects: [],
      },);
    }

    return Response.json({ ok: true, },);
  },);

  clickToken(component, 2,);
  clickToken(component, 2,);
  component._draw();
  await Bun.sleep(0,);

  const zoneCall = apiFetchMock.mock.calls.find(([url,],) => url.includes("/zone-at?",));
  expect(zoneCall?.[0],).toContain("x=2&y=2&z=0",);
  const posts = () =>
    apiFetchMock.mock.calls.filter(([url, init,],) => url.endsWith("/travel",) && init?.method === "POST");

  expect(posts().length,).toBe(1,);
  expect(JSON.parse(String(posts()[0]?.[1]?.body,),),).toEqual({ toId: "loc-b", mode: "walk", },);

  await component.refresh();
  expect(posts().length,).toBe(1,);
});

/** Payload bound to a map: origin 0,0 with 2 world tiles per grid cell. */
const boundPayload = {
  messageId: "m1",
  createdAt: "2026-01-01T00:00:00Z",
  state: {
    grid: { width: 10, height: 8, },
    entities: [],
    mapId: "map-1",
    originX: 0,
    originY: 0,
    cellSize: 2,
  },
  analysis: { movements: [], added: [], removed: [], },
};

const boundZone = { id: "z1", name: "Gate", x: 4, y: 2, width: 2, height: 2, locationId: "loc-b", };

async function makeBoundComponent(): Promise<GameCanvasComponent> {
  const component = makeComponent(new FakeRoot(),);
  await component.init();
  apiFetchMock.mockClear();
  return component;
}

/** Build a CanvasScene response bound to map-1 by default. */
function boundScene(overrides: Record<string, unknown> = {},): Record<string, unknown> {
  return {
    schemaVersion: 1,
    chatId: "chat-1",
    binding: { mapId: "map-1", originX: 0, originY: 0, cellSize: 2, },
    map: {
      id: "map-1",
      name: "Overworld",
      width: 20,
      height: 16,
      tileAssetId: null,
      tileUrl: null,
    },
    zones: [boundZone,],
    state: boundPayload.state,
    analysis: boundPayload.analysis,
    objects: [],
    ...overrides,
  };
}

/** Serve the bound scene; `sceneStatus` drives the scene-read outcome. */
function serveBound(sceneStatus = 200,): void {
  apiFetchMock.mockImplementation(async (url: string,) => {
    if (url.endsWith("/canvas-scene",)) {
      return sceneStatus === 200
        ? Response.json(boundScene(),)
        : new Response(null, { status: sceneStatus, },);
    }

    if (url.includes("/zone-at?",)) { return Response.json({ data: { id: "z1", locationId: "loc-b", }, },); }
    if (url.endsWith("/travel",)) { return new Response(null, { status: 403, },); }
    return Response.json({ ok: true, },);
  },);
}

test("a bound state draws zones behind tokens and a bare-ground click resolves through zone-at", async () => {
  currentChat = { id: "chat-1", world_id: "w1", current_location_id: "loc-a", };
  const component = await makeBoundComponent();
  serveBound();
  await component.refresh();

  expect(component.zones,).toEqual([boundZone,],);
  expect(drawSceneMock.mock.calls.at(-1,)?.[7],).toEqual({
    zones: [boundZone,],
    transform: { originX: 0, originY: 0, cellSize: 2, },
  },);

  apiFetchMock.mockClear();
  // Cell (2,1) -> world (4,2) through the shared transform. The 10x8 grid
  // renders at 48px cells inside the 640x320 stub, so the CSS-scaled click
  // lands on the centre of that cell.
  component.onCanvasClick({ clientX: 160, clientY: 60, } as MouseEvent,);
  await Bun.sleep(0,);

  const zoneCall = apiFetchMock.mock.calls.find(([url,],) => url.includes("/zone-at?",));
  expect(zoneCall?.[0],).toContain("/maps/map-1/zone-at?x=4&y=2&z=0",);
  expect(toastMock.mock.calls.at(-1,),).toEqual(["toasts.gameCanvas.travelRejected", "error",],);
  expect(component.selected,).toBeNull();
});

test("a failed scene read keeps the last good layer", async () => {
  currentChat = { id: "chat-1", world_id: "w1", current_location_id: "loc-a", };
  const component = await makeBoundComponent();
  serveBound();
  await component.refresh();
  expect(component.zones.length,).toBe(1,);

  serveBound(500,);
  await component.refresh();
  expect(component.zones,).toEqual([boundZone,],);
  expect(component.error,).toBe("Game state load failed (500)",);
});

test("refresh consumes canvas-scene in one fetch and draws zones behind a bare grid", async () => {
  currentChat = { id: "chat-1", world_id: "w1", current_location_id: "loc-a", };
  const component = await makeBoundComponent();
  apiFetchMock.mockImplementation(async (url: string,) =>
    url.endsWith("/canvas-scene",)
      ? Response.json(boundScene({
        binding: { mapId: "map-1", originX: 0, originY: 0, cellSize: 1, },
        state: { grid: boundPayload.state.grid, entities: [], },
      },),)
      : Response.json({ ok: true, },)
  );

  await component.refresh();

  expect(component.zones,).toEqual([boundZone,],);
  expect(drawSceneMock.mock.calls.at(-1,)?.[7],).toEqual({
    zones: [boundZone,],
    transform: { originX: 0, originY: 0, cellSize: 1, },
  },);

  expect(drawSceneMock.mock.calls.at(-1,)?.[8],).toBeNull();
  expect(apiFetchMock.mock.calls.map(([url,],) => url),).toEqual(["/api/v1/chats/chat-1/canvas-scene",],);
});

test("a failed scene read keeps the last good layer", async () => {
  currentChat = { id: "chat-1", world_id: "w1", current_location_id: "loc-a", };
  const component = await makeBoundComponent();
  serveBound();
  await component.refresh();
  expect(component.zones.length,).toBe(1,);

  serveBound(500,);
  await component.refresh();
  expect(component.zones,).toEqual([boundZone,],);
  expect(component.error,).toBe("Game state load failed (500)",);
});

test("a malformed binding degrades to the bare grid without blanking", async () => {
  const component = await makeBoundComponent();
  apiFetchMock.mockImplementation(async (url: string,) =>
    url.endsWith("/canvas-scene",)
      ? Response.json(boundScene({
        binding: null,
        zones: [],
        state: { ...boundPayload.state, cellSize: 0, },
      },),)
      : Response.json({ ok: true, },)
  );

  await component.refresh();

  expect(component.zones,).toEqual([],);
  expect(drawSceneMock.mock.calls.at(-1,)?.[7],).toBeUndefined();
});

test("a bound grid wider than the render cap shows an explicit unsupported state", async () => {
  const component = await makeBoundComponent();
  apiFetchMock.mockImplementation(async (url: string,) =>
    url.endsWith("/canvas-scene",)
      ? Response.json(boundScene({
        state: { ...boundPayload.state, grid: { width: 100, height: 8, }, },
      },),)
      : Response.json({ ok: true, },)
  );

  drawSceneMock.mockClear();
  drawPlaceholderMock.mockClear();
  await component.refresh();

  expect(drawSceneMock.mock.calls.length,).toBe(0,);
  expect(String(drawPlaceholderMock.mock.calls.at(-1,)?.[4],),).toContain("too large",);
});

test("a scene tile URL loads once and draws under the grid; an absent tile draws none", async () => {
  const globalRecord = globalThis as Record<string, unknown>;
  const originalImage = globalRecord.Image;
  const created: { image: FakeImage | null } = { image: null, };
  class FakeImage {
    src = "";
    onload: (() => void) | null = null;
    constructor() {
      created.image = this;
    }
  }

  try {
    currentChat = { id: "chat-1", world_id: "w1", current_location_id: "loc-a", };
    const component = await makeBoundComponent();
    globalRecord.Image = FakeImage;
    apiFetchMock.mockImplementation(async (url: string,) =>
      url.endsWith("/canvas-scene",)
        ? Response.json(boundScene({
          map: {
            id: "map-1",
            name: "Overworld",
            width: 20,
            height: 16,
            tileAssetId: "tile-1",
            tileUrl: "/api/v1/assets/tile-1/raw?expires=1&sig=s",
          },
        },),)
        : Response.json({ ok: true, },)
    );

    await component.refresh();
    expect(created.image?.src,).toBe("/api/v1/assets/tile-1/raw?expires=1&sig=s",);
    expect(drawSceneMock.mock.calls.at(-1,)?.[8],).toBeNull();

    created.image?.onload?.();
    expect(drawSceneMock.mock.calls.at(-1,)?.[8],).toBe(created.image,);
    expect(toastMock.mock.calls.length,).toBe(0,);

    apiFetchMock.mockImplementation(async (url: string,) =>
      url.endsWith("/canvas-scene",)
        ? Response.json(boundScene(),)
        : Response.json({ ok: true, },)
    );

    await component.refresh();
    expect(drawSceneMock.mock.calls.at(-1,)?.[8],).toBeNull();
  } finally {
    globalRecord.Image = originalImage;
  }
});

test("unresolved tiles and server-rejected hops surface a toast", async () => {
  currentChat = { id: "chat-1", world_id: "w1", current_location_id: "loc-a", };
  const component = await makeTokenComponent(2,);
  apiFetchMock.mockImplementation(async (url: string,) => {
    if (url.includes("/vn-choices?sceneIndex=",)) { return Response.json({ choices: [], },); }
    if (url.endsWith("/maps",)) { return Response.json({ data: [{ id: "map-1", },], },); }
    if (url.includes("/zone-at?",)) { return Response.json({ data: null, },); }
    return Response.json({ ok: true, },);
  },);

  clickToken(component, 2,);
  await Bun.sleep(0,);
  expect(toastMock.mock.calls.at(-1,)?.[0],).toBe("toasts.gameCanvas.noDestination",);

  toastMock.mockClear();
  apiFetchMock.mockImplementation(async (url: string,) => {
    if (url.includes("/vn-choices?sceneIndex=",)) { return Response.json({ choices: [], },); }
    if (url.endsWith("/maps",)) { return Response.json({ data: [{ id: "map-1", },], },); }
    if (url.includes("/zone-at?",)) { return Response.json({ data: { locationId: "loc-b", }, },); }
    if (url.endsWith("/travel",)) { return new Response(null, { status: 403, },); }
    return Response.json({ ok: true, },);
  },);

  clickToken(component, 2,);
  await Bun.sleep(0,);
  expect(toastMock.mock.calls.at(-1,),).toEqual(["toasts.gameCanvas.travelRejected", "error",],);
});

const SCENE: GameStateBody = {
  messageId: "m1",
  createdAt: "2026-12-05T00:00:00Z",
  state: {
    grid: { width: 10, height: 10, },
    entities: [
      { id: "e1", name: "Aria", kind: "pc", x: 2, y: 3, },
      { id: "e2", name: "Goblin", kind: "enemy", x: 6, y: 7, },
    ],
  },
  analysis: { movements: [], added: ["e1", "e2",], removed: [], },
};

async function sceneComponent(): Promise<GameCanvasComponent> {
  const root = new FakeRoot();
  const component = makeComponent(root,);
  await component.init();
  component.gameState = SCENE;
  component.analysis = SCENE.analysis;
  // drawScene is mocked here; mirror the 10x48 CSS box it would size the canvas to.
  root.canvas.clientWidth = 480;
  root.canvas.clientHeight = 480;
  return component;
}

function keyEvent(key: string, modified = false,): { event: KeyboardEvent; preventDefault: () => void } {
  const preventDefault = mock(() => {},);
  const event = {
    key,
    altKey: false,
    ctrlKey: modified,
    metaKey: false,
    preventDefault,
  } as unknown as KeyboardEvent;

  return { event, preventDefault, };
}

test("pointer and keyboard selection share the selectAt hit-test seam", async () => {
  const component = await sceneComponent();
  const original = component.selectAt.bind(component,);
  const coords: Array<[number, number,]> = [];
  const seam = mock((x: number, y: number,) => {
    coords.push([x, y,],);
    original(x, y,);
  },);

  component.selectAt = seam;

  // Pointer: center of e1 is (2.5, 3.5) cells at 48 CSS px each.
  component.onCanvasClick({ clientX: 2.5 * 48, clientY: 3.5 * 48, } as MouseEvent,);

  // Keyboard: arrow to e2, then Enter commits through the same seam.
  component.cycleToken(1,);
  component.onCanvasKeydown(keyEvent("Enter",).event,);

  expect(seam,).toHaveBeenCalledTimes(2,);
  expect(coords,).toEqual([
    [2.5 * 48, 3.5 * 48,],
    [6.5 * 48, 7.5 * 48,],
  ],);

  expect(component.selected?.id,).toBe("e2",);
});

test("arrow keys wrap through tokens without committing the selection", async () => {
  const component = await sceneComponent();
  component.cycleToken(1,);
  expect(component.announcement,).toContain("Aria",);
  component.cycleToken(1,);
  expect(component.announcement,).toContain("Goblin",);
  component.cycleToken(1,);
  expect(component.announcement,).toContain("Aria",);
  component.cycleToken(-1,);
  expect(component.announcement,).toContain("Goblin",);
  expect(component.selected,).toBeNull();
});

test("keydown maps arrows and Enter/Space, and ignores modified keys", async () => {
  const component = await sceneComponent();
  const cycle = mock(component.cycleToken.bind(component,),);
  const activate = mock(component.activateToken.bind(component,),);
  component.cycleToken = cycle;
  component.activateToken = activate;

  for (const key of ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown",]) {
    const { event, preventDefault, } = keyEvent(key,);
    component.onCanvasKeydown(event,);
    expect(preventDefault,).toHaveBeenCalledTimes(1,);
  }

  expect(cycle,).toHaveBeenCalledTimes(4,);

  for (const key of ["Enter", " ",]) {
    component.onCanvasKeydown(keyEvent(key,).event,);
  }

  expect(activate,).toHaveBeenCalledTimes(2,);

  component.onCanvasKeydown(keyEvent("ArrowRight", true,).event,);
  expect(cycle,).toHaveBeenCalledTimes(4,);
});

test("zoom steps scale the fitted cell size and clamp at both ends", async () => {
  const component = await sceneComponent();
  const canvas = component._canvas();
  expect(canvas,).not.toBeNull();
  if (!canvas) { return; }

  // 480px container / 10 cols fits at the 48px cap; zoom multiplies the fit.
  expect(component._cellSize(canvas,),).toBe(48,);
  component.zoomIn();
  expect(component.zoomLevel,).toBe(1.5,);
  expect(component._cellSize(canvas,),).toBe(72,);
  component.zoomIn();
  expect(component._cellSize(canvas,),).toBe(96,);
  component.zoomIn();
  expect(component._cellSize(canvas,),).toBe(144,);
  component.zoomIn();
  expect(component.zoomLevel,).toBe(3,);
  expect(component._cellSize(canvas,),).toBe(144,);
  component.zoomOut();
  expect(component._cellSize(canvas,),).toBe(96,);
  component.resetZoom();
  expect(component.zoomLevel,).toBe(1,);
  expect(component._cellSize(canvas,),).toBe(48,);
  component.zoomOut();
  expect(component.zoomLevel,).toBe(1,);
});

test("keydown maps +/−/0 to zoom steps and reset", async () => {
  const component = await sceneComponent();
  component.onCanvasKeydown(keyEvent("+",).event,);
  expect(component.zoomLevel,).toBe(1.5,);
  component.onCanvasKeydown(keyEvent("-",).event,);
  expect(component.zoomLevel,).toBe(1,);
  component.zoomIn();
  component.onCanvasKeydown(keyEvent("0",).event,);
  expect(component.zoomLevel,).toBe(1,);
});

test("a successful refresh announces the diff analysis", async () => {
  apiFetchMock.mockImplementation(async () =>
    Response.json(boundScene({
      binding: null,
      map: null,
      zones: [],
      state: SCENE.state,
      analysis: SCENE.analysis,
    },),)
  );

  const component = makeComponent(new FakeRoot(),);
  await component.init();

  expect(component.analysis,).toEqual(SCENE.analysis,);
  expect(component.announcement,).toBe("Moved: 0 · Added: 2 · Removed: 0",);
});

const canvasHtml = readFileSync(
  join(import.meta.dir, "..", "..", "..", "components", "chat", "game-canvas.html",),
  "utf8",
);

test("the canvas is focusable, named, and carries fallback text", () => {
  const tag = canvasHtml.slice(canvasHtml.indexOf("<canvas",), canvasHtml.indexOf("</canvas>",),);
  expect(tag,).toContain('tabindex="0"',);
  expect(tag,).toMatch(/role="[a-z]+"/,);
  expect(tag,).toContain("aria-label=",);
  expect(tag,).toContain('@keydown="onCanvasKeydown($event)"',);
  expect(tag,).toContain("selectable tokens",);
});

test("exactly one polite live region mirrors the announcement", () => {
  expect(canvasHtml.match(/aria-live=/g,)?.length,).toBe(1,);
  expect(canvasHtml,).toContain('aria-live="polite"',);
  expect(canvasHtml,).toContain('x-text="announcement"',);
});

test("the refresh button has a 44px touch target", () => {
  expect(canvasHtml,).toContain("game-canvas__refresh",);
  expect(canvasHtml,).toMatch(/\.game-canvas__refresh\s*\{[^}]*min-height:\s*44px/,);
  expect(canvasHtml,).toMatch(/\.game-canvas__refresh\s*\{[^}]*min-width:\s*44px/,);
});

test("zoom controls and the scroll wrapper are in the template", () => {
  expect(canvasHtml,).toContain("game-canvas__scroll",);
  expect(canvasHtml,).toContain('@click="zoomIn()"',);
  expect(canvasHtml,).toContain('@click="zoomOut()"',);
  expect(canvasHtml,).toContain('@click="resetZoom()"',);
  expect(canvasHtml,).toContain('data-testid="game-canvas-zoom-level"',);
  expect(canvasHtml,).toContain("gameCanvas.zoomIn",);
  expect(canvasHtml,).toContain("gameCanvas.zoomOut",);
  expect(canvasHtml,).toContain("gameCanvas.zoomReset",);
});
