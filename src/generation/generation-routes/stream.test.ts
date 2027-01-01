/**
 * Tests for the HTMX SSE generation-stream endpoint
 * (`handleGenerationStream`): replay on reconnect, live subscription,
 * done/error signalling, and keepalive headers.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import type { TestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { getOrCreateBuffer, removeBuffer, STREAM_THINKING_TYPE, } from "../stream-buffer";
import { handleGenerationStream, } from "./stream";

const seenChatIds: string[] = [];
let db: Kysely<DB>;
let ownerId: string;
let sqlite: TestDb["sqlite"] | null = null;

beforeEach(async () => {
  const { db: freshDb, sqlite: raw, } = await createTestDb();
  db = freshDb;
  sqlite = raw;
  ownerId = `owner-${crypto.randomUUID()}`;
  await insertUsers(db, `${ownerId}-user`, "Owner", { id: ownerId, } as never,);
  await insertActors(db, "Owner", { id: ownerId, actor_type: "user", user_id: ownerId, } as never,);
},);

afterEach(() => {
  for (const id of seenChatIds) { removeBuffer(id,); }
  seenChatIds.length = 0;
  if (sqlite) { sqlite.close(); }
  sqlite = null;
},);

/** */
function chatId(): string {
  const id = `stream-test-${crypto.randomUUID()}`;
  seenChatIds.push(id,);
  return id;
}

/**
 * @param response
 */
async function readAll(response: Response,): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) { return ""; }
  const decoder = new TextDecoder();
  let out = "";
  for (;;) {
    const { done, value, } = await reader.read();
    if (done) { break; }
    out += decoder.decode(value, { stream: true, },);
  }

  out += decoder.decode();
  return out;
}

const sleep = (ms: number,) => new Promise((resolve,) => setTimeout(resolve, ms,));

describe("handleGenerationStream", () => {
  test("returns 401 when unauthenticated", async () => {
    const res = await handleGenerationStream(chatId(), new Headers(), db,);
    expect(res.status,).toBe(401,);
  });

  test("returns 403 for a non-participant of the chat", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    const outsider = `outsider-${crypto.randomUUID()}`;
    await insertUsers(db, `${outsider}-user`, "Outsider", { id: outsider, } as never,);
    await insertActors(db, "Outsider", { id: outsider, actor_type: "user", user_id: outsider, } as never,);

    const res = await handleGenerationStream(chat, new Headers(), db, outsider,);
    expect(res.status,).toBe(403,);
  });

  test("returns 400 when chatId is missing", async () => {
    const res = await handleGenerationStream("", new Headers(), db, ownerId,);
    expect(res.status,).toBe(400,);
    expect(await res.json(),).toMatchObject({ error: "chatId is required", },);
  });

  test("sets SSE response headers for a participant", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);

    const res = await handleGenerationStream(chat, new Headers(), db, ownerId,);
    expect(res.headers.get("Content-Type",),).toBe("text/event-stream",);
    expect(res.headers.get("Cache-Control",),).toBe("no-cache",);
    expect(res.headers.get("Connection",),).toBe("keep-alive",);
    expect(res.headers.get("X-Accel-Buffering",),).toBe("no",);
    expect(res.headers.get("Vary",),).toBe("Accept",);
  });

  test("replays buffered events and closes when the buffer is done", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    const buf = getOrCreateBuffer(chat,);
    buf.append("stream-update", { html: "<p>one</p>", },);
    buf.append("stream-update", { html: "<p>two</p>", },);
    buf.signalDone();

    const res = await handleGenerationStream(chat, new Headers(), db, ownerId,);
    const body = await readAll(res,);
    expect(body,).toContain("event: stream-update\n",);
    expect(body,).toContain("data: <p>one</p>",);
    expect(body,).toContain("data: <p>two</p>",);
  });

  test("emits retry once at stream start and an id on every event frame", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    const buf = getOrCreateBuffer(chat,);
    buf.append("stream-update", { html: "one", },);
    buf.append("stream-update", { html: "two", },);
    buf.signalDone();

    const body = await readAll(await handleGenerationStream(chat, new Headers(), db, ownerId,),);
    expect(body.startsWith("retry: 3000\n\n",),).toBe(true,);
    expect(body.split("retry: 3000",).length - 1,).toBe(1,);

    const eventBlocks = body.split("\n\n",).filter((block,) => block.includes("event: ",));
    expect(eventBlocks.length,).toBe(3,);
    const ids = eventBlocks.map((block,) => block.split("\n",).find((line,) => line.startsWith("id: ",)));
    expect(ids,).toEqual(["id: 1", "id: 2", "id: 3",],);
    const numericIds = ids.map((line,) => Number(line!.slice("id: ".length,),));
    for (let i = 1; i < numericIds.length; i++) {
      expect(numericIds[i]!,).toBeGreaterThan(numericIds[i - 1]!,);
    }
  });

  test("replays only events after the Last-Event-ID sequence", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    const buf = getOrCreateBuffer(chat,);
    buf.append("stream-update", { html: "a", },);
    buf.append("stream-update", { html: "b", },);
    buf.append("stream-update", { html: "c", },);
    buf.signalDone();

    const headers = new Headers({ "Last-Event-ID": "1", },);
    const body = await readAll(await handleGenerationStream(chat, headers, db, ownerId,),);
    expect(body,).not.toContain("data: a",);
    expect(body,).toContain("data: b",);
    expect(body,).toContain("data: c",);
  });

  test("resuming with an emitted id yields only the events after that frame", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    const buf = getOrCreateBuffer(chat,);
    buf.append("stream-update", { html: "a", },);
    buf.append("stream-update", { html: "b", },);
    buf.append("stream-update", { html: "c", },);
    buf.signalDone();

    const first = await readAll(await handleGenerationStream(chat, new Headers(), db, ownerId,),);
    const match = first.match(/id: (\d+)\nevent: stream-update\ndata: a\n\n/,);
    expect(match,).not.toBeNull();
    const resumeId = match![1]!;

    const resumed = await readAll(
      await handleGenerationStream(chat, new Headers({ "Last-Event-ID": resumeId, },), db, ownerId,),
    );

    expect(resumed,).not.toContain("data: a",);
    expect(resumed,).toContain("data: b",);
    expect(resumed,).toContain("data: c",);
    expect(resumed,).toContain("id: 2\nevent: stream-update\ndata: b",);
    const resumedIds = [...resumed.matchAll(/^id: (\d+)$/gm,),].map((match,) => Number(match[1],));
    expect(resumedIds,).toEqual([2, 3, 4,],);
  });

  test("prefixes every line of multi-line html with data:", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    getOrCreateBuffer(chat,).append("stream-update", { html: "line1\nline2", },);
    getOrCreateBuffer(chat,).signalDone();

    const body = await readAll(await handleGenerationStream(chat, new Headers(), db, ownerId,),);
    expect(body,).toContain("data: line1\ndata: line2",);
  });

  test("emits stream-error and closes when no active generation exists", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    const res = await handleGenerationStream(chat, new Headers(), db, ownerId,);
    const body = await readAll(res,);
    expect(body,).toContain("retry: 3000",);
    expect(body,).toContain("id: 0\nevent: stream-error",);
    expect(body,).toContain("data: No active generation",);
  }, 20_000,);

  test("streams live events and a done event on completion", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    const buf = getOrCreateBuffer(chat,);

    const chunks: string[] = [];
    const consume = (async () => {
      const reader = (await handleGenerationStream(chat, new Headers(), db, ownerId,)).body!.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value, } = await reader.read();
        if (done) { break; }
        chunks.push(decoder.decode(value, { stream: true, },),);
      }

      chunks.push(decoder.decode(),);
    })();

    // Let the stream subscribe to the buffer, then push a live event.
    await sleep(50,);
    buf.append("stream-update", { html: "<p>live</p>", },);
    buf.signalDone();

    await consume;
    const body = chunks.join("",);
    expect(body,).toContain("retry: 3000",);
    expect(body,).toContain("id: 1\nevent: stream-update",);
    expect(body,).toContain("data: <p>live</p>",);
    const doneBlock = body.split("\n\n",).find((block,) => block.includes("event: stream-done",));
    expect(doneBlock,).toContain("id: 2\nevent: stream-done",);
    expect(body,).toContain("event: stream-done\ndata: {}",);

    // The terminal done frame must detach the stream from the buffer: the
    // buffer lives on for 300s and the subscriber would otherwise pin the
    // closed controller (and keep the keepalive interval alive) until the
    // buffer is evicted.
    expect(buf.subscriberCount,).toBe(0,);
  });

  test("streams a stream-error event when the buffer signals an error", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    const buf = getOrCreateBuffer(chat,);

    const chunks: string[] = [];
    const consume = (async () => {
      const reader = (await handleGenerationStream(chat, new Headers(), db, ownerId,)).body!.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value, } = await reader.read();
        if (done) { break; }
        chunks.push(decoder.decode(value, { stream: true, },),);
      }

      chunks.push(decoder.decode(),);
    })();

    await sleep(50,);
    buf.signalError("provider blew up",);

    await consume;
    const body = chunks.join("",);
    expect(body,).toContain("id: 0\nevent: stream-error",);
    expect(body,).toContain('data: {"error":"provider blew up"}',);
    expect(buf.subscriberCount,).toBe(0,);
  });

  test("closes with a terminal frame when the buffer already errored before connect", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    getOrCreateBuffer(chat,).signalError("pre-failed",);

    const body = await readAll(await handleGenerationStream(chat, new Headers(), db, ownerId,),);
    expect(body.startsWith("retry: 3000\n\n",),).toBe(true,);
    expect(body,).toContain("id: 0\nevent: stream-error",);
    expect(body,).toContain('data: {"error":"pre-failed"}',);
  });

  test("markdown mode emits the format marker and raw markdown payloads", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    const buf = getOrCreateBuffer(chat,);
    buf.append("stream-update", { html: "<div class=message><p>bold</p></div>", text: "**bold**", },);
    buf.signalDone();

    const body = await readAll(
      await handleGenerationStream(chat, new Headers(), db, ownerId, undefined, true,),
    );

    expect(body.startsWith("retry: 3000\n\n: format markdown\n\n",),).toBe(true,);
    expect(body,).toContain("data: **bold**",);
    expect(body,).not.toContain("<div class=message>",);
  });

  test("without markdown mode payloads stay HTML and no marker is emitted", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    const buf = getOrCreateBuffer(chat,);
    buf.append("stream-update", { html: "<p>rendered</p>", text: "**raw**", },);
    buf.signalDone();

    const body = await readAll(await handleGenerationStream(chat, new Headers(), db, ownerId,),);
    expect(body,).not.toContain(": format markdown",);
    expect(body,).toContain("data: <p>rendered</p>",);
    expect(body,).not.toContain("data: **raw**",);
  });

  test("markdown mode falls back to html for events without text", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    const buf = getOrCreateBuffer(chat,);
    buf.append("stream-update", { html: "<p>html only</p>", },);
    buf.signalDone();

    const body = await readAll(
      await handleGenerationStream(chat, new Headers(), db, ownerId, undefined, true,),
    );

    expect(body,).toContain("data: <p>html only</p>",);
  });

  test("markdown mode keeps tool_call frames html-only", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    const buf = getOrCreateBuffer(chat,);
    buf.append("tool_call", { html: "<div class=tool-call>lookup</div>", },);
    buf.signalDone();

    const body = await readAll(
      await handleGenerationStream(chat, new Headers(), db, ownerId, undefined, true,),
    );

    expect(body,).toContain("data: <div class=tool-call>lookup</div>",);
  });

  test("markdown mode emits dedicated stream-thinking frames with the text snapshot", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    const buf = getOrCreateBuffer(chat,);
    buf.append(STREAM_THINKING_TYPE, { html: "thinking-html-payload", text: "hmm thought", },);
    buf.append("stream-update", { html: "<p>answer</p>", text: "answer", },);
    buf.signalDone();

    const body = await readAll(
      await handleGenerationStream(chat, new Headers(), db, ownerId, undefined, true,),
    );

    expect(body,).toContain("event: stream-thinking\n",);
    expect(body,).toContain("data: hmm thought",);
    expect(body,).toContain("event: stream-update\n",);
    expect(body,).toContain("data: answer",);
    expect(body,).not.toContain("thinking-html-payload",);
  });

  test("HTML mode keeps thinking frames byte-identical legacy stream-update framing", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    const buf = getOrCreateBuffer(chat,);
    buf.append(STREAM_THINKING_TYPE, { html: "thinking-html-payload", text: "hmm thought", },);
    buf.signalDone();

    const body = await readAll(await handleGenerationStream(chat, new Headers(), db, ownerId,),);

    expect(body,).toContain("event: stream-update\n",);
    expect(body,).toContain("data: thinking-html-payload",);
    expect(body,).not.toContain("stream-thinking",);
    expect(body,).not.toContain("hmm thought",);
  });

  test("markdown mode swaps live (post-subscribe) frames to text", async () => {
    const chat = chatId();
    await insertChats(db, "Test", ownerId, { id: chat, } as never,);
    await insertChatParticipants(db, chat, ownerId, { role_in_chat: "owner", } as never,);
    const buf = getOrCreateBuffer(chat,);

    const chunks: string[] = [];
    const consume = (async () => {
      const reader = (
        await handleGenerationStream(chat, new Headers(), db, ownerId, undefined, true,)
      ).body!.getReader();

      const decoder = new TextDecoder();
      for (;;) {
        const { done, value, } = await reader.read();
        if (done) { break; }
        chunks.push(decoder.decode(value, { stream: true, },),);
      }

      chunks.push(decoder.decode(),);
    })();

    await sleep(50,);
    buf.append("stream-update", { html: "<p>live bubble</p>", text: "live raw", },);
    buf.signalDone();

    await consume;
    const body = chunks.join("",);
    expect(body,).toContain("data: live raw",);
    expect(body,).not.toContain("<p>live bubble</p>",);
    expect(buf.subscriberCount,).toBe(0,);
  });
});
