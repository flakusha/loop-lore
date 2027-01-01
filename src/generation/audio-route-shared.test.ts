// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the asset-persist tail of the shared audio route prelude:
 * a cancel after `createAsset` or a `linkAsset` failure must not orphan
 * the just-created audio asset, and cleanup failures must never mask
 * the original outcome.
 */
import { afterAll, beforeAll, describe, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { GenerationStatus, MessageRole, PolicyType, } from "../db/enums";
import type { DB, } from "../db/schema";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../test-utils/insert-helpers";
import { describeOrSkip, ISOLATED, } from "../test-utils/isolate-only";
import { uid, } from "../utils";
import type * as audioRouteShared from "./audio-route-shared";
import type { DiscardOnCancelHandle, } from "./cancellation-actions/side-effects";
import { activeGenerations, chatToAttempt, } from "./cancellation-tracker";
import type { ActiveGeneration, } from "./cancellation-tracker/types";
import { GENERATION_PAUSED_KEY, } from "./global-hold";
import { StreamingRepetitionDetector, } from "./repetition-detector";
import type { GenerationChatLink, } from "./route-guards";
import { DEFAULT_REPETITION_DETECTION, } from "./types";

type PersistGeneratedAudioOpts = audioRouteShared.PersistGeneratedAudioOpts;

/** Deletions observed by the isolated deleteAsset spy. */
const deleteCalls: string[] = [];
/** Link calls observed by the isolated linkAsset spy. */
const linkCalls: string[] = [];
/** When non-null, linkAsset rejects with this error. */
let linkFailure: Error | null = null;
/** When non-null, deleteAsset rejects with this error. */
let deleteFailure: Error | null = null;

let beginAudioRoute: typeof audioRouteShared.beginAudioRoute;
let persistGeneratedAudio: typeof audioRouteShared.persistGeneratedAudio;

if (ISOLATED) {
  // Mock the barrel the code under test imports from; bun does not
  // rebind a consumer through a mocked `export *` shim module.
  mock.module("../assets/service", () => ({
    createAsset: async (opts: { input: { filename: string } },) => ({
      asset: {
        id: `asset-${opts.input.filename}`,
        filename: opts.input.filename,
        mime_type: "audio/wav",
      },
    }),
    linkAsset: async (opts: { assetId: string },) => {
      linkCalls.push(opts.assetId,);
      if (linkFailure) { throw linkFailure; }
    },
    deleteAsset: async (opts: { assetId: string },) => {
      deleteCalls.push(opts.assetId,);
      if (deleteFailure) { throw deleteFailure; }
      return true;
    },
  }),);
}

// mock.module only rebinds modules imported after registration, so the
// code under test must be imported here (a module-loading boundary, not
// a runtime-selected dependency).
({ beginAudioRoute, persistGeneratedAudio, } = await import("./audio-route-shared"));

const db = {} as Kysely<DB>;

function opts(discard: DiscardOnCancelHandle,): PersistGeneratedAudioOpts {
  return {
    db,
    userId: "user-1",
    uploadDir: "/tmp/audio-route-shared-test",
    filenamePrefix: "ambient",
    mimeType: "audio/wav",
    buffer: Buffer.alloc(4,),
    altText: "alt",
    label: "audio",
    messageId: "message-1",
    resolvedChatId: "chat-1",
    discard,
    extra: {},
  };
}

describeOrSkip("persistGeneratedAudio orphan cleanup", () => {
  test("deletes the created asset when cancelled after createAsset", async () => {
    let discarded = false;
    const handle: DiscardOnCancelHandle = { isDiscarded: () => discarded, signal: new AbortController().signal, };
    // Flip to discarded after createAsset ran (first check passed) but
    // before the post-create re-check.
    const promise = persistGeneratedAudio(opts(handle,),);
    discarded = true;
    const res = await promise;
    expect(res.status,).toBe(409,);
    expect(deleteCalls,).toHaveLength(1,);
    expect(deleteCalls[0],).toContain("ambient-",);
  });

  test("deletes the created asset when linkAsset throws, rethrowing the original error", async () => {
    deleteCalls.length = 0;
    linkCalls.length = 0;
    linkFailure = new Error("link failed",);
    try {
      const handle: DiscardOnCancelHandle = { isDiscarded: () => false, signal: new AbortController().signal, };
      await expect(persistGeneratedAudio(opts(handle,),),).rejects.toThrow("link failed",);
      expect(linkCalls,).toHaveLength(1,);
      expect(deleteCalls,).toHaveLength(1,);
      expect(deleteCalls[0],).toContain("ambient-",);
    } finally {
      linkFailure = null;
    }
  });

  test("a cleanup failure never masks the original outcome", async () => {
    deleteCalls.length = 0;
    deleteFailure = new Error("delete failed",);
    try {
      // Cancel path: cleanup throws, response stays a cancellation.
      let discarded = false;
      const handle: DiscardOnCancelHandle = { isDiscarded: () => discarded, signal: new AbortController().signal, };
      const promise = persistGeneratedAudio(opts(handle,),);
      discarded = true;
      const res = await promise;
      expect(res.status,).toBe(409,);

      // Link-failure path: cleanup throws, original error still wins.
      linkFailure = new Error("link failed",);
      const handle2: DiscardOnCancelHandle = { isDiscarded: () => false, signal: new AbortController().signal, };
      await expect(persistGeneratedAudio(opts(handle2,),),).rejects.toThrow("link failed",);
      expect(deleteCalls.length,).toBeGreaterThanOrEqual(2,);
    } finally {
      deleteFailure = null;
      linkFailure = null;
    }
  });
},);

/** Narrow a beginAudioRoute outcome to its refusal Response. */
async function refusal(result: Promise<unknown>,): Promise<Response> {
  const value = await result;
  if (!(value instanceof Response)) { throw new Error("expected a refusal Response",); }
  return value;
}

describe("beginAudioRoute", () => {
  let testDb: Kysely<DB>;
  let ownerId = "";
  let strangerId = "";
  let chatId = "";
  let otherChatId = "";
  let messageId = "";
  let otherChatMessageId = "";

  beforeAll(async () => {
    ({ db: testDb, } = await createTestDb());
    ownerId = uid();
    strangerId = uid();
    chatId = uid();
    otherChatId = uid();
    await insertUsers(testDb, `${ownerId}-user`, "Owner", { id: ownerId, } as never,);
    await insertUsers(testDb, `${strangerId}-user`, "Stranger", { id: strangerId, } as never,);
    await insertActors(testDb, "Owner", { id: ownerId, actor_type: "user", user_id: ownerId, } as never,);
    await insertChats(testDb, "Audio Chat", ownerId, { id: chatId, } as never,);
    await insertChats(testDb, "Other Chat", ownerId, { id: otherChatId, } as never,);
    await insertChatParticipants(testDb, chatId, ownerId, { role_in_chat: "owner", } as never,);
    await insertChatParticipants(testDb, otherChatId, ownerId, { role_in_chat: "owner", } as never,);
    messageId = await insertMessages(testDb, chatId, ownerId, MessageRole.User, "hello",);
    otherChatMessageId = await insertMessages(testDb, otherChatId, ownerId, MessageRole.User, "other",);
  },);

  afterAll(async () => {
    await testDb.destroy();
  },);

  test("401s an unauthenticated caller before touching the database", async () => {
    const res = await refusal(beginAudioRoute<GenerationChatLink>({}, undefined, undefined, undefined,),);
    expect(res.status,).toBe(401,);
    expect(await res.json(),).toEqual({ error: "Authentication required", status: 401, },);
  });

  test("400s a non-object body after authentication", async () => {
    for (const body of [null, undefined, [], 42, "rain",] as unknown[]) {
      const res = await refusal(beginAudioRoute<GenerationChatLink>(body, testDb, ownerId, null,),);
      expect(res.status,).toBe(400,);
      expect(await res.json(),).toEqual({ error: "Request body must be a JSON object", status: 400, },);
    }
  });

  test("propagates chat-resolution refusals", async () => {
    const missing = await refusal(
      beginAudioRoute<GenerationChatLink>({ messageId: uid(), }, testDb, ownerId, null,),
    );

    expect(missing.status,).toBe(404,);
    expect(await missing.json(),).toEqual({ error: "Message not found", status: 404, },);

    const mismatch = await refusal(
      beginAudioRoute<GenerationChatLink>({ chatId, messageId: otherChatMessageId, }, testDb, ownerId, null,),
    );

    expect(mismatch.status,).toBe(400,);
    expect(await mismatch.json(),).toEqual({ error: "Message does not belong to chat", status: 400, },);

    const forbidden = await refusal(beginAudioRoute<GenerationChatLink>({ chatId, }, testDb, strangerId, null,),);
    expect(forbidden.status,).toBe(403,);
    const body = await forbidden.json() as { error: string };
    expect(body.error,).toBe("Forbidden",);
  });

  test("409s while the global generation hold is engaged without masking chat refusals", async () => {
    await testDb.insertInto("system_config",).values({
      key: GENERATION_PAUSED_KEY,
      value: "true",
      description: "test hold",
    },).execute();

    try {
      const held = await refusal(beginAudioRoute<GenerationChatLink>({ chatId, }, testDb, ownerId, null,),);
      expect(held.status,).toBe(409,);
      expect(await held.json(),).toEqual({
        error: "Generation is paused by the operator - try again later",
        status: 409,
      },);

      const foreign = await refusal(beginAudioRoute<GenerationChatLink>({ chatId, }, testDb, strangerId, null,),);
      expect(foreign.status,).toBe(403,);
    } finally {
      await testDb.deleteFrom("system_config",).where("key", "=", GENERATION_PAUSED_KEY,).execute();
    }
  });

  test("409s a paused chat after auth without registering a discard handle", async () => {
    await testDb.updateTable("chats",).set({ story_state: JSON.stringify({ isPaused: true, },), },)
      .where("id", "=", chatId,).execute();

    try {
      const paused = await refusal(beginAudioRoute<GenerationChatLink>({ chatId, }, testDb, ownerId, null,),);
      expect(paused.status,).toBe(409,);
      expect((await paused.json() as { error: string }).error,).toBe("Chat is paused - resume to generate",);

      const foreign = await refusal(beginAudioRoute<GenerationChatLink>({ chatId, }, testDb, strangerId, null,),);
      expect(foreign.status,).toBe(403,);
    } finally {
      await testDb.updateTable("chats",).set({ story_state: "{}", },).where("id", "=", chatId,).execute();
    }
  });

  test("returns the resolved context and the discard handle", async () => {
    const body: GenerationChatLink = { messageId, };
    const result = await beginAudioRoute<GenerationChatLink>(body, testDb, ownerId, null,);
    if (result instanceof Response) { throw new Error(`unexpected refusal ${result.status}`,); }

    expect(result.req,).toBe(body,);
    expect(result.db,).toBe(testDb,);
    expect(result.userId,).toBe(ownerId,);
    expect(result.resolvedChatId,).toBe(chatId,);
    expect(result.discard.isDiscarded(),).toBe(false,);
    expect(result.discard.signal.aborted,).toBe(false,);

    const unlinked = await beginAudioRoute<GenerationChatLink>({}, testDb, ownerId, null,);
    if (unlinked instanceof Response) { throw new Error(`unexpected refusal ${unlinked.status}`,); }

    expect(unlinked.resolvedChatId,).toBeUndefined();
  });

  test("registers the discard handle on the chat's active generation attempt", async () => {
    const attemptId = uid();
    const active: ActiveGeneration = {
      attemptId,
      chatId,
      parentMessageId: uid(),
      actorId: ownerId,
      abortController: new AbortController(),
      startedAt: Date.now(),
      repetitionDetector: new StreamingRepetitionDetector(DEFAULT_REPETITION_DETECTION,),
      policyConfig: { expectedPolicy: PolicyType.Sfw, cancel: false, },
      responseLimitConfig: { maxResponses: 50, isGroupChat: false, currentCount: 0, },
      streaming: false,
      chunksReceived: 0,
      charsReceived: 0,
      status: GenerationStatus.Streaming,
      lastRenderedChunkIndex: -1,
      deliveryConfirmed: false,
      stepIndex: 0,
      totalSteps: 1,
    };

    const priorGen = activeGenerations.get(attemptId,);
    const priorChat = chatToAttempt.get(chatId,);
    activeGenerations.set(attemptId, active,);
    chatToAttempt.set(chatId, attemptId,);
    try {
      const result = await beginAudioRoute<GenerationChatLink>({ chatId, }, testDb, ownerId, null,);
      if (result instanceof Response) { throw new Error(`unexpected refusal ${result.status}`,); }

      expect(result.discard.isDiscarded(),).toBe(false,);
      const jobs = Array.from(active.sideEffectJobs?.values() ?? [],);
      expect(jobs.map((job,) => job.kind),).toEqual(["tts",],);

      const job = jobs[0];
      if (!job) { throw new Error("expected a registered side-effect job",); }
      await job.cancel();
      expect(result.discard.isDiscarded(),).toBe(true,);
      expect(result.discard.signal.aborted,).toBe(true,);
    } finally {
      if (priorGen === undefined) { activeGenerations.delete(attemptId,); }
      else { activeGenerations.set(attemptId, priorGen,); }

      if (priorChat === undefined) { chatToAttempt.delete(chatId,); }
      else { chatToAttempt.set(chatId, priorChat,); }
    }
  });
});
