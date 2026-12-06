// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Wire-boundary parsing for `/api/peer-work/run` relay headers and bodies.
 * Every reject here is a fail-closed boundary: a malformed header must never
 * widen the TTL or silently drop a hop from the loop path.
 */
import { beforeAll, describe, expect, test, } from "bun:test";
import type { ChunkEvent, } from "../generation/providers/types";
import { createLogger, } from "../logger";
import {
  assemblePeerWorkChunks,
  DEFAULT_PEER_HOP_TTL,
  encodePeerWorkChunk,
  MAX_PEER_HOP_TTL,
  parseHopPath,
  parseHopTtl,
  parsePeerWorkChunkLine,
  parsePeerWorkRunRequest,
} from "./peer-work-wire";

beforeAll(() => {
  createLogger({ level: "error", },);
},);

function contentChunk(content: string,): ChunkEvent {
  return { type: "content", content, } as ChunkEvent;
}

function doneChunk(): ChunkEvent {
  return {
    type: "done",
    finishReason: "stop",
    usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3, },
  } as ChunkEvent;
}

describe("parseHopTtl", () => {
  test("a missing header gets the default, not an unbounded TTL", () => {
    expect(parseHopTtl(null,),).toBe(DEFAULT_PEER_HOP_TTL,);
    expect(DEFAULT_PEER_HOP_TTL,).toBe(MAX_PEER_HOP_TTL,);
    expect(MAX_PEER_HOP_TTL,).toBe(4,);
  });

  test("accepts the 1..MAX integer range only", () => {
    expect(parseHopTtl("1",),).toBe(1,);
    expect(parseHopTtl("4",),).toBe(4,);
    expect(parseHopTtl("0",),).toBeNull();
    expect(parseHopTtl("5",),).toBeNull();
    expect(parseHopTtl("2.5",),).toBeNull();
    expect(parseHopTtl("abc",),).toBeNull();
    expect(parseHopTtl("",),).toBeNull();
  });
});

describe("parseHopPath", () => {
  test("missing and empty headers mean no visited hops", () => {
    expect(parseHopPath(null,),).toEqual([],);
    expect(parseHopPath("",),).toEqual([],);
  });

  test("canonicalizes origins in visit order", () => {
    expect(parseHopPath("https://a.example/chat,https://b.example:8443/x",),).toEqual([
      "https://a.example",
      "https://b.example:8443",
    ],);
  });

  test("rejects non-URL entries and overlong paths", () => {
    expect(parseHopPath("https://a.example,not-a-url",),).toBeNull();
    expect(parseHopPath("ftp://a.example",),).toBeNull();
    expect(
      parseHopPath("https://a.example,https://b.example,https://c.example,https://d.example,https://e.example",),
    ).toBeNull();
  });
});

describe("parsePeerWorkRunRequest", () => {
  test("accepts a well-formed request with numeric params", () => {
    const request = parsePeerWorkRunRequest({
      provider: "local",
      model: "test",
      assignmentKey: "a-1",
      workloadClass: "chat",
      messages: [{ role: "user", content: "hi", },],
      params: { temperature: 0.5, maxTokens: 32, },
    },);

    expect(request?.provider,).toBe("local",);
    expect(request?.messages,).toEqual([{ role: "user", content: "hi", },],);
    expect(request?.params,).toEqual({ temperature: 0.5, maxTokens: 32, },);
  });

  test("rejects missing fields, bad roles and non-array messages", () => {
    expect(parsePeerWorkRunRequest(null,),).toBeNull();
    expect(parsePeerWorkRunRequest({ provider: "local", },),).toBeNull();
    expect(parsePeerWorkRunRequest({
      provider: "local",
      model: "test",
      assignmentKey: "a-1",
      workloadClass: "chat",
      messages: [{ role: "hacker", content: "hi", },],
    },),).toBeNull();

    expect(parsePeerWorkRunRequest({
      provider: "local",
      model: "test",
      assignmentKey: "a-1",
      workloadClass: "chat",
      messages: "hi",
    },),).toBeNull();
  });

  test("drops non-numeric params instead of coercing them", () => {
    const request = parsePeerWorkRunRequest({
      provider: "local",
      model: "test",
      assignmentKey: "a-1",
      workloadClass: "chat",
      messages: [],
      params: { temperature: "hot", maxTokens: 32, },
    },);

    expect(request?.params,).toEqual({ maxTokens: 32, },);
  });
});

describe("peer work chunk codec", () => {
  test("encode/parse round-trips a content chunk", () => {
    const line = encodePeerWorkChunk(contentChunk("hello",),);
    expect(line?.endsWith("\n",),).toBe(true,);
    expect(parsePeerWorkChunkLine(line!,),).toEqual({ type: "content", content: "hello", },);
  });

  test("unknown chunk types never flow into the assembler", () => {
    const line = encodePeerWorkChunk({ type: "future-kind", content: "x", } as unknown as ChunkEvent,);
    expect(parsePeerWorkChunkLine(line!,),).toBeNull();
    expect(parsePeerWorkChunkLine("",),).toBeNull();
    expect(parsePeerWorkChunkLine("not json",),).toBeNull();
  });

  test("assembly needs a usage-bearing done chunk", () => {
    expect(assemblePeerWorkChunks([contentChunk("hi",), doneChunk(),],)?.content,).toBe("hi",);
    expect(assemblePeerWorkChunks([contentChunk("hi",),],),).toBeNull();
    expect(
      assemblePeerWorkChunks([contentChunk("hi",), { type: "done", } as ChunkEvent,],),
    ).toBeNull();
  });
});
