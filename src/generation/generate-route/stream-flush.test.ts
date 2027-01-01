// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Tests for SSE stream flush helpers (chunk flush + render-index bookkeeping). */
import { afterEach, describe, expect, test, } from "bun:test";
import { activeGenerations, } from "../cancellation-manager";
import type { ActiveGeneration, } from "../cancellation-manager";
import { STREAM_THINKING_TYPE, StreamBuffer, } from "../stream-buffer";
import { flushChunk, recordLastRendered, } from "./stream-flush";

afterEach(() => {
  activeGenerations.delete("attempt-1",);
},);

describe("flushChunk", () => {
  test("appends to the buffer and enqueues encoded bytes", () => {
    const buffer = new StreamBuffer();
    const chunks: Uint8Array[] = [];
    const controller = {
      enqueue: (c: Uint8Array,) => {
        chunks.push(c,);
      },
    } as unknown as ReadableStreamDefaultController;

    const seq = flushChunk(controller, buffer, "hello",);
    expect(seq,).toBe(0,);
    expect(new TextDecoder().decode(chunks[0],),).toBe("hello",);
    expect(flushChunk(controller, buffer, " world",),).toBe(1,);
  });

  test("passes the optional markdown text through to the buffer only", () => {
    const buffer = new StreamBuffer();
    const chunks: Uint8Array[] = [];
    const controller = {
      enqueue: (c: Uint8Array,) => {
        chunks.push(c,);
      },
    } as unknown as ReadableStreamDefaultController;

    flushChunk(controller, buffer, "data: {json}\n\n", "raw markdown",);
    expect(new TextDecoder().decode(chunks[0],),).toBe("data: {json}\n\n",);
    expect(buffer.replay()[0]!.text,).toBe("raw markdown",);
    expect(buffer.replay()[0]!.html,).toBe("data: {json}\n\n",);
  });

  test("buffers under a dedicated event type when one is passed, bytes unchanged", () => {
    const buffer = new StreamBuffer();
    const chunks: Uint8Array[] = [];
    const controller = {
      enqueue: (c: Uint8Array,) => {
        chunks.push(c,);
      },
    } as unknown as ReadableStreamDefaultController;

    flushChunk(controller, buffer, "data: {thinking}\n\n", "hmm", STREAM_THINKING_TYPE,);
    expect(new TextDecoder().decode(chunks[0],),).toBe("data: {thinking}\n\n",);
    expect(buffer.replay()[0],).toEqual({
      type: "stream-thinking",
      html: "data: {thinking}\n\n",
      text: "hmm",
      sequence: 0,
    },);
  });
});

describe("recordLastRendered", () => {
  test("updates the index for a tracked attempt", () => {
    activeGenerations.set("attempt-1", {
      lastRenderedChunkIndex: -1,
    } as unknown as ActiveGeneration,);

    recordLastRendered("attempt-1", 7,);
    expect(activeGenerations.get("attempt-1",)?.lastRenderedChunkIndex,).toBe(7,);
  });

  test("ignores unknown attempt ids", () => {
    expect(() => recordLastRendered("nope", 3,)).not.toThrow();
  });
});
