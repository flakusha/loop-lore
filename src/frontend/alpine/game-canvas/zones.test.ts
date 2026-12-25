// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for frontend/alpine/game-canvas/zones.ts — chat world reads and the
 * single-request CanvasScene fetch, with the API fetch mocked out (no network).
 */
import { afterEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../../test-utils/isolate-only";

const apiFetchMock = mock(async (_url: string, _init?: RequestInit,) => new Response(null, { status: 404, },));

// ISOLATED-only: mock.module is process-global and poisons later files.
if (ISOLATED) {
  mock.module("../htmx", () => ({ apiFetch: apiFetchMock, }),);
}

// A static import would evaluate the module before the mock.module registration.
const { fetchCanvasScene, readChatWorld, } = await import("./zones");

const realAlpine = (globalThis as Record<string, unknown>).Alpine;

function okScene() {
  return new Response(
    JSON.stringify({
      schemaVersion: 1,
      chatId: "c1",
      binding: null,
      map: null,
      zones: [{ id: "z1", name: "Gate", x: 0, y: 0, width: 2, height: 2, locationId: null, },],
      state: null,
      analysis: null,
      objects: [],
    },),
    {
      status: 200,
      headers: { "Content-Type": "application/json", },
    },
  );
}

afterEach(() => {
  (globalThis as Record<string, unknown>).Alpine = realAlpine;
  apiFetchMock.mockClear();
  apiFetchMock.mockImplementation(async (_url: string, _init?: RequestInit,) => new Response(null, { status: 404, },));
},);

describeOrSkip("readChatWorld", () => {
  test("is unbound without the Alpine chat store", () => {
    delete (globalThis as Record<string, unknown>).Alpine;
    expect(readChatWorld(),).toEqual({ worldId: null, locationId: null, },);
  });

  test("reads the world and location ids from the chat store", () => {
    (globalThis as Record<string, unknown>).Alpine = {
      store: (name: string,) =>
        name === "chat" ? { currentChat: { world_id: "w1", current_location_id: "l1", }, } : undefined,
    };

    expect(readChatWorld(),).toEqual({ worldId: "w1", locationId: "l1", },);
  });

  test("ignores non-string ids", () => {
    (globalThis as Record<string, unknown>).Alpine = {
      store: () => ({ currentChat: { world_id: 7, }, }),
    };

    expect(readChatWorld(),).toEqual({ worldId: null, locationId: null, },);
  });
},);

describeOrSkip("fetchCanvasScene", () => {
  test("hits the canvas-scene route once and returns the scene", async () => {
    apiFetchMock.mockImplementation(async () => okScene());
    const result = await fetchCanvasScene("chat/1", () => false,);
    expect(result.status,).toBe("ok",);
    if (result.status === "ok") {
      expect(result.scene.zones,).toEqual([
        { id: "z1", name: "Gate", x: 0, y: 0, width: 2, height: 2, locationId: null, },
      ],);
    }

    expect(apiFetchMock.mock.calls.length,).toBe(1,);
    const [url, init,] = apiFetchMock.mock.calls[0] ?? [];
    expect(url,).toBe("/api/v1/chats/chat%2F1/canvas-scene",);
    expect((init?.headers as unknown as Record<string, string>).Accept,).toBe("application/json",);
    expect((init as unknown as { allowNon2xx?: boolean } | undefined)?.allowNon2xx,).toBe(true,);
  });

  test("classifies 404 as not-found", async () => {
    expect(await fetchCanvasScene("c1", () => false,),).toEqual({ status: "not-found", },);
  });

  test("classifies other HTTP failures with their status", async () => {
    apiFetchMock.mockImplementation(async () => new Response(null, { status: 500, },));
    expect(await fetchCanvasScene("c1", () => false,),).toEqual({ status: "http-error", httpStatus: 500, },);
  });

  test("drops a late response after a swap", async () => {
    apiFetchMock.mockImplementation(async () => okScene());
    expect(await fetchCanvasScene("c1", () => true,),).toEqual({ status: "destroyed", },);
  });

  test("classifies a malformed body as malformed", async () => {
    apiFetchMock.mockImplementation(async () => new Response("null", { status: 200, },));
    expect(await fetchCanvasScene("c1", () => false,),).toEqual({ status: "malformed", },);
  });

  test("classifies a thrown fetch as failed with its message", async () => {
    apiFetchMock.mockImplementation(async () => {
      throw new Error("down",);
    },);

    expect(await fetchCanvasScene("c1", () => false,),).toEqual({ status: "failed", message: "down", },);
  });
},);
