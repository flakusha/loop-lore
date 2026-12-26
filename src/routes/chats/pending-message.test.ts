// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pending-message route tests: auth + chat ownership, one-shot answer
 * idempotency, control SSE publication, and the real send-pipeline seam.
 */
import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { Config, } from "../../config/schema";
import { createConfigSchema, } from "../../config/schema-class";
import type { DB, } from "../../db/schema";
import { AskUserContract, } from "../../generation/ask-user";
import { insertPendingMessage, listPendingMessages, } from "../../generation/pending-message-store";
import { getOrCreateBuffer, removeBuffer, } from "../../generation/stream-buffer";
import { publishPendingMessageChanges, } from "../../integrations/harness/pending-message-sse";
import { createTestDb, destroyTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChatParticipants, insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import { pendingMessageRoutes, } from "./pending-message";

const OWNER_ID = randomUUID();
const OUTSIDER_ID = randomUUID();
const CHAT_ID = randomUUID();

/** Mount the route under a test identity with a recording send seam. */
function makeApp(
  db: Kysely<DB>,
  userId: string | null,
  contract: AskUserContract,
  sent: string[],
) {
  const config = createConfigSchema().defaults as Config;
  return new Elysia()
    .derive(() => ({ userId, userRole: "member", }))
    .use(pendingMessageRoutes({
      database: db,
      config,
      contract,
      publish: publishPendingMessageChanges,
      send: async (params,) => {
        sent.push(params.body.content,);
        return new Response(null, { status: 201, },);
      },
    }, "/api/v1",),);
}

/** Owner-created chat with the outsider deliberately unowned. */
async function seed(
  db: Kysely<DB>,
  opts?: { chatId?: string; visibility?: string },
): Promise<void> {
  const chatId = opts?.chatId ?? CHAT_ID;
  await insertUsers(db, `owner-${OWNER_ID}`, "Owner", { id: OWNER_ID, } as never,);
  await insertActors(db, "Owner", { id: OWNER_ID, user_id: OWNER_ID, owner_id: OWNER_ID, } as never,);
  await insertUsers(db, `outsider-${OUTSIDER_ID}`, "Outsider", { id: OUTSIDER_ID, } as never,);
  await insertActors(db, "Outsider", {
    id: OUTSIDER_ID,
    user_id: OUTSIDER_ID,
    owner_id: OUTSIDER_ID,
  } as never,);

  await insertChats(db, "Pending Message Chat", OWNER_ID, {
    id: chatId,
    type: "group",
    ...(opts?.visibility ? { visibility: opts.visibility, } : {}),
  } as never,);

  await insertChatParticipants(db, chatId, OWNER_ID, {} as never,);
}

function answerRequest(answer: string, chatId = CHAT_ID,): Request {
  return new Request(`http://localhost/api/v1/chats/${chatId}/pending-message/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json", },
    body: JSON.stringify({ answer, },),
  },);
}

function watchFrames(chatId: string,) {
  const buffer = getOrCreateBuffer(chatId,);
  const frames: { type: string; html: string }[] = [];
  const unsub = buffer.subscribe((event,) => {
    frames.push({ type: event.type, html: event.html, },);
  },);

  return {
    frames,
    done: () => {
      unsub();
      removeBuffer(chatId,);
    },
  };
}

describe("pending-message route", () => {
  test("owner answers once: SSE state, steer injection, idempotent replay", async () => {
    const fixture = await createTestDb();
    const contract = new AskUserContract();
    const sent: string[] = [];
    const watcher = watchFrames(CHAT_ID,);
    try {
      await seed(fixture.db,);
      contract.ask({ chatId: CHAT_ID, question: "Which path?", },);
      publishPendingMessageChanges(contract,);
      await insertPendingMessage(fixture.db, contract.pendingFor(CHAT_ID,)!,);
      const app = makeApp(fixture.db, OWNER_ID, contract, sent,);

      const res = await app.handle(answerRequest("Left",),);
      expect(res.status,).toBe(201,);
      expect(await listPendingMessages(fixture.db,),).toEqual([],);
      expect(sent,).toEqual(['Answer to your question "Which path?": Left',],);
      expect(watcher.frames.length,).toBe(2,);
      expect(watcher.frames[1]!.type,).toBe("pending_message:changed",);
      expect(JSON.parse(watcher.frames[1]!.html,).pending,).toBeNull();

      const replay = await app.handle(answerRequest("Left",),);
      expect(replay.status,).toBe(409,);
      expect(sent.length,).toBe(1,);
      expect(watcher.frames.length,).toBe(2,);

      const state = await app.handle(
        new Request(`http://localhost/api/v1/chats/${CHAT_ID}/pending-message`,),
      );

      expect(state.status,).toBe(200,);
      expect(await state.json(),).toMatchObject({ chatId: CHAT_ID, pending: null, },);
    } finally {
      watcher.done();
      await destroyTestDb(fixture,);
    }
  });

  test("anonymous and non-owner callers are refused without side effects", async () => {
    const fixture = await createTestDb();
    const contract = new AskUserContract();
    const sent: string[] = [];
    const watcher = watchFrames(CHAT_ID,);
    try {
      await seed(fixture.db,);
      contract.ask({ chatId: CHAT_ID, question: "Which path?", },);
      publishPendingMessageChanges(contract,);

      const anonymous = makeApp(fixture.db, null, contract, sent,);
      const anonAnswer = await anonymous.handle(answerRequest("Left",),);
      const anonState = await anonymous.handle(
        new Request(`http://localhost/api/v1/chats/${CHAT_ID}/pending-message`,),
      );

      expect(anonAnswer.status,).toBe(401,);
      expect(anonState.status,).toBe(401,);

      const outsider = makeApp(fixture.db, OUTSIDER_ID, contract, sent,);
      const outsiderAnswer = await outsider.handle(answerRequest("Left",),);
      const outsiderState = await outsider.handle(
        new Request(`http://localhost/api/v1/chats/${CHAT_ID}/pending-message`,),
      );

      expect(outsiderAnswer.status,).toBe(404,);
      expect(outsiderState.status,).toBe(404,);

      expect(sent,).toEqual([],);
      expect(watcher.frames.length,).toBe(1,);
      expect(contract.pendingFor(CHAT_ID,)?.question,).toBe("Which path?",);
    } finally {
      watcher.done();
      await destroyTestDb(fixture,);
    }
  });

  test("owner dismissal publishes state and a replay is refused", async () => {
    const fixture = await createTestDb();
    const contract = new AskUserContract();
    const sent: string[] = [];
    const watcher = watchFrames(CHAT_ID,);
    try {
      await seed(fixture.db,);
      contract.ask({ chatId: CHAT_ID, question: "Stay?", },);
      publishPendingMessageChanges(contract,);
      await insertPendingMessage(fixture.db, contract.pendingFor(CHAT_ID,)!,);
      const app = makeApp(fixture.db, OWNER_ID, contract, sent,);
      const url = `http://localhost/api/v1/chats/${CHAT_ID}/pending-message`;

      const first = await app.handle(new Request(url, { method: "DELETE", },),);
      expect(first.status,).toBe(200,);
      expect(await listPendingMessages(fixture.db,),).toEqual([],);
      expect(await first.json(),).toMatchObject({ chatId: CHAT_ID, pending: null, },);
      const replay = await app.handle(new Request(url, { method: "DELETE", },),);
      expect(replay.status,).toBe(409,);
      expect(sent,).toEqual([],);
      expect(watcher.frames.length,).toBe(2,);
      expect(JSON.parse(watcher.frames[1]!.html,).pending,).toBeNull();
    } finally {
      watcher.done();
      await destroyTestDb(fixture,);
    }
  });

  test("answer still succeeds when best-effort DB cleanup throws", async () => {
    const fixture = await createTestDb();
    const contract = new AskUserContract();
    const sent: string[] = [];
    const watcher = watchFrames(CHAT_ID,);
    try {
      await seed(fixture.db,);
      contract.ask({ chatId: CHAT_ID, question: "Which path?", },);
      publishPendingMessageChanges(contract,);
      await insertPendingMessage(fixture.db, contract.pendingFor(CHAT_ID,)!,);
      const app = makeApp(fixture.db, OWNER_ID, contract, sent,);

      // Make deletePendingMessage throw inside the POST handler.
      fixture.sqlite.query("DROP TABLE pending_messages",).run();

      const res = await app.handle(answerRequest("Left",),);
      expect(res.status,).toBe(201,);
      expect(sent,).toEqual(['Answer to your question "Which path?": Left',],);
      expect(watcher.frames.length,).toBe(2,);
      expect(JSON.parse(watcher.frames[1]!.html,).pending,).toBeNull();

      const replay = await app.handle(answerRequest("Left",),);
      expect(replay.status,).toBe(409,);
      expect(sent.length,).toBe(1,);
    } finally {
      watcher.done();
      await destroyTestDb(fixture,);
    }
  });

  test("public-chat outsider cannot answer: 404, pending row and SSE untouched", async () => {
    const fixture = await createTestDb();
    const contract = new AskUserContract();
    const sent: string[] = [];
    const chatId = randomUUID();
    const watcher = watchFrames(chatId,);
    try {
      await seed(fixture.db, { chatId, visibility: "public", },);
      contract.ask({ chatId, question: "Which path?", },);
      publishPendingMessageChanges(contract,);
      await insertPendingMessage(fixture.db, contract.pendingFor(chatId,)!,);
      const outsider = makeApp(fixture.db, OUTSIDER_ID, contract, sent,);

      const read = await outsider.handle(
        new Request(`http://localhost/api/v1/chats/${chatId}/pending-message`,),
      );

      expect(read.status,).toBe(200,);

      const res = await outsider.handle(answerRequest("Left", chatId,),);
      expect(res.status,).toBe(404,);
      expect(await res.json(),).toMatchObject({ code: "NOT_FOUND", error: "Chat not found", },);
      expect(sent,).toEqual([],);
      expect(watcher.frames.length,).toBe(1,);
      expect(contract.pendingFor(chatId,)?.question,).toBe("Which path?",);
      expect(await listPendingMessages(fixture.db,),).toHaveLength(1,);
    } finally {
      watcher.done();
      await destroyTestDb(fixture,);
    }
  });

  test("public-chat outsider cannot dismiss pending state", async () => {
    const fixture = await createTestDb();
    const contract = new AskUserContract();
    const sent: string[] = [];
    const chatId = randomUUID();
    const watcher = watchFrames(chatId,);
    try {
      await seed(fixture.db, { chatId, visibility: "public", },);
      contract.ask({ chatId, question: "Stay?", },);
      publishPendingMessageChanges(contract,);
      await insertPendingMessage(fixture.db, contract.pendingFor(chatId,)!,);
      const outsider = makeApp(fixture.db, OUTSIDER_ID, contract, sent,);

      const res = await outsider.handle(
        new Request(`http://localhost/api/v1/chats/${chatId}/pending-message`, {
          method: "DELETE",
        },),
      );

      expect(res.status,).toBe(404,);
      expect(await res.json(),).toMatchObject({ code: "NOT_FOUND", error: "Chat not found", },);
      expect(contract.pendingFor(chatId,)?.question,).toBe("Stay?",);
      expect(await listPendingMessages(fixture.db,),).toHaveLength(1,);
      expect(watcher.frames.length,).toBe(1,);
      expect(sent,).toEqual([],);
    } finally {
      watcher.done();
      await destroyTestDb(fixture,);
    }
  });

  test("public-chat participant answers and dismisses", async () => {
    const fixture = await createTestDb();
    const contract = new AskUserContract();
    const sent: string[] = [];
    const chatId = randomUUID();
    const participantId = randomUUID();
    const watcher = watchFrames(chatId,);
    try {
      await seed(fixture.db, { chatId, visibility: "public", },);
      await insertUsers(fixture.db, `participant-${participantId}`, "Participant", {
        id: participantId,
      } as never,);

      await insertActors(fixture.db, "Participant", {
        id: participantId,
        user_id: participantId,
        owner_id: participantId,
      } as never,);

      await insertChatParticipants(fixture.db, chatId, participantId, {} as never,);
      contract.ask({ chatId, question: "Which path?", },);
      publishPendingMessageChanges(contract,);
      await insertPendingMessage(fixture.db, contract.pendingFor(chatId,)!,);
      const participant = makeApp(fixture.db, participantId, contract, sent,);

      const answer = await participant.handle(answerRequest("Left", chatId,),);
      expect(answer.status,).toBe(201,);
      expect(sent,).toEqual(['Answer to your question "Which path?": Left',],);
      expect(await listPendingMessages(fixture.db,),).toEqual([],);

      contract.ask({ chatId, question: "Stay?", },);
      publishPendingMessageChanges(contract,);
      await insertPendingMessage(fixture.db, contract.pendingFor(chatId,)!,);
      const dismiss = await participant.handle(
        new Request(`http://localhost/api/v1/chats/${chatId}/pending-message`, {
          method: "DELETE",
        },),
      );

      expect(dismiss.status,).toBe(200,);
      expect(await dismiss.json(),).toMatchObject({ chatId, pending: null, },);
      expect(await listPendingMessages(fixture.db,),).toEqual([],);
    } finally {
      watcher.done();
      await destroyTestDb(fixture,);
    }
  });
});
