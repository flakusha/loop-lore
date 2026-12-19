// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Canvas click writeback: every write target comes from a server response,
 * and only one writeback is ever in flight per component.
 */
import { afterEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../../test-utils/isolate-only";
import type { GameCanvasEntity, } from "./draw";
import { createCanvasWriteback, writeCanvasSelection, } from "./writeback";

interface Call {
  url: string;
  opts?: RequestInit;
}

let fetchCalls: Call[] = [];
let fetchHandler: ((url: string, opts?: RequestInit,) => Response | Promise<Response>) | null = null;
const realAlpine = (globalThis as Record<string, unknown>).Alpine;

if (ISOLATED) {
  mock.module("../htmx", () => ({
    apiFetch: async (url: string, opts?: RequestInit,) => {
      fetchCalls.push({ url, opts, },);
      if (!fetchHandler) { return new Response("{}", { status: 200, },); }
      return fetchHandler(url, opts,);
    },
  }),);
}

const ENTITY: GameCanvasEntity = { id: "e1", name: "Goblin", kind: "npc", x: 1, y: 2, };
const alive = () => false;

function resetState(): void {
  fetchCalls = [];
  fetchHandler = null;
  (globalThis as Record<string, unknown>).Alpine = realAlpine;
}

function choicesHandler(choices: Array<{ id: string; text: string }>,) {
  return (url: string,) => {
    if (url.includes("/select",)) { return Response.json({ ok: true, },); }
    return Response.json({ choices, },);
  };
}

describeOrSkip("writeCanvasSelection", () => {
  afterEach(resetState,);

  test("a missing chat never reaches the network", async () => {
    await writeCanvasSelection(
      { entity: ENTITY, cellX: ENTITY.x, cellY: ENTITY.y, mapId: null, },
      null,
      null,
      alive,
    );

    expect(fetchCalls,).toEqual([],);
  });

  test("a matching VN choice POSTs the server-owned choice id", async () => {
    fetchHandler = choicesHandler([{ id: "c1", text: "Go north", },],);
    const token = { ...ENTITY, id: "c1", };

    await writeCanvasSelection(
      { entity: token, cellX: token.x, cellY: token.y, mapId: null, },
      "chat-1",
      null,
      alive,
    );

    expect(fetchCalls.length,).toBe(2,);
    const [get, post,] = fetchCalls;
    expect(get?.url,).toContain("/vn-choices",);
    expect(post?.url,).toContain("/vn-choices/c1/select",);
    expect(post?.opts?.method,).toBe("POST",);
    expect(JSON.parse(String(post?.opts?.body,),),).toEqual({ choiceId: "c1", },);
  });

  test("a map hit travels to the server-resolved destination, never an invented id", async () => {
    fetchHandler = (url: string,) => {
      if (url.includes("/travel",)) { return Response.json({ ok: true, },); }
      if (url.includes("/zone-at",)) {
        return Response.json({ data: { id: "z1", locationId: "to-1", }, },);
      }

      if (url.includes("/maps",)) { return Response.json({ data: [{ id: "m1", },], },); }
      return Response.json({ choices: [], },);
    };

    (globalThis as Record<string, unknown>).Alpine = {
      store: () => ({ currentChat: { world_id: "w1", current_location_id: "from-1", }, }),
    };

    await writeCanvasSelection(
      { entity: ENTITY, cellX: ENTITY.x, cellY: ENTITY.y, mapId: null, },
      "chat-1",
      null,
      alive,
    );

    const travel = fetchCalls.find((call,) => call.url.includes("/travel",));
    expect(travel?.url,).toContain("/locations/from-1/travel",);
    expect(JSON.parse(String(travel?.opts?.body,),),).toEqual({ toId: "to-1", mode: "walk", },);
  });

  test("a destroyed component swallows the late response", async () => {
    fetchHandler = choicesHandler([{ id: "c1", text: "Go north", },],);

    await writeCanvasSelection(
      { entity: { ...ENTITY, id: "c1", }, cellX: ENTITY.x, cellY: ENTITY.y, mapId: null, },
      "chat-1",
      null,
      () => true,
    );

    expect(fetchCalls.length,).toBe(1,);
  });
},);

describeOrSkip("createCanvasWriteback", () => {
  afterEach(resetState,);

  test("a second click waits out the in-flight writeback", async () => {
    const deferred = Promise.withResolvers<Response>();
    fetchHandler = () => deferred.promise;
    (globalThis as Record<string, unknown>).Alpine = { store: () => ({ currentChat: null, }), };
    const launch = createCanvasWriteback(alive,);

    launch({
      target: { entity: ENTITY, cellX: ENTITY.x, cellY: ENTITY.y, mapId: null, },
      chatId: "chat-1",
      transform: null,
    },);

    launch({
      target: { entity: ENTITY, cellX: ENTITY.x, cellY: ENTITY.y, mapId: null, },
      chatId: "chat-1",
      transform: null,
    },);

    expect(fetchCalls.length,).toBe(1,);

    deferred.resolve(Response.json({ choices: [], },),);
    for (let i = 0; i < 8; i++) { await Promise.resolve(); }
  });

  test("a destroyed component never launches", async () => {
    const launch = createCanvasWriteback(() => true);

    launch({
      target: { entity: ENTITY, cellX: ENTITY.x, cellY: ENTITY.y, mapId: null, },
      chatId: "chat-1",
      transform: null,
    },);

    expect(fetchCalls,).toEqual([],);
  });
},);
