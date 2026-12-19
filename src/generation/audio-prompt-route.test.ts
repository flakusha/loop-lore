// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for POST /api/v1/generation/audio: auth, chat ownership (IDOR),
 * request validation, and the success path (provider dispatch + asset
 * persistence).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { loadConfig, } from "../config/load";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActors, insertChatParticipants, insertChats, insertUsers, } from "../test-utils/insert-helpers";
import { uid, } from "../utils";
import { handleAudioGeneration, } from "./audio-prompt-route";
import type { AudioGenRequest, AudioProvider, } from "./audio/types";
import { registerAudioProvider, unregisterAudioProvider, } from "./audio/types";

/** Stored audio workflow the user picked; the real resolver must honour it. */
const STORED_AUDIO_WORKFLOW = "stored-audio-workflow";

/** Fake provider so the success path runs without a ComfyUI server. */
const fakeProvider: AudioProvider = {
  id: "test:fake",
  async generate(request,) {
    return { ok: true, buffer: Buffer.from(`fake-audio:${request.prompt}`,), mimeType: "audio/wav", };
  },
};

describe("handleAudioGeneration", () => {
  let db: Kysely<DB>;
  let ownerId = "";
  let chatId = "";
  let strangerId = "";

  beforeAll(async () => {
    createLogger({ level: "error", },);
    registerAudioProvider(fakeProvider,);
    ({ db, } = await createTestDb());

    ownerId = uid();
    strangerId = uid();
    chatId = uid();

    await insertUsers(db, `${ownerId}-user`, "Owner", { id: ownerId, } as never,);
    await insertUsers(db, `${strangerId}-user`, "Stranger", { id: strangerId, } as never,);
    await insertActors(db, "Owner", { id: ownerId, actor_type: "user", user_id: ownerId, } as never,);
    await insertChats(db, "Audio Chat", ownerId, { id: chatId, } as never,);
    await insertChatParticipants(db, chatId, ownerId, { role_in_chat: "owner", } as never,);
  },);

  afterAll(async () => {
    unregisterAudioProvider(fakeProvider.id,);
    await db.destroy();
  },);

  test("401s an unauthenticated caller before touching the database", async () => {
    const res = await handleAudioGeneration({ prompt: "thunder", }, db, undefined,);
    expect(res.status,).toBe(401,);
  });

  test("400s on an empty or over-long prompt", async () => {
    expect((await handleAudioGeneration({ prompt: "   ", }, db, ownerId,)).status,).toBe(400,);
    expect((await handleAudioGeneration({ prompt: "x".repeat(2_001,), }, db, ownerId,)).status,).toBe(400,);
  });

  test("400s on out-of-range seconds", async () => {
    expect((await handleAudioGeneration({ prompt: "thunder", seconds: 0, }, db, ownerId,)).status,).toBe(400,);
    expect((await handleAudioGeneration({ prompt: "thunder", seconds: 9_999, }, db, ownerId,)).status,).toBe(400,);
  });

  test("403s when the caller has no access to the linked chat", async () => {
    const res = await handleAudioGeneration({ prompt: "thunder", chatId, }, db, strangerId,);
    expect(res.status,).toBe(403,);
  });

  test("400s for an unknown provider id after passing validation", async () => {
    const res = await handleAudioGeneration({ prompt: "thunder", provider: "nope", }, db, ownerId,);
    expect(res.status,).toBe(400,);
  });

  test("501s when no operator-configured audio provider is available", async () => {
    const res = await handleAudioGeneration({ prompt: "thunder", }, db, ownerId,);
    expect(res.status,).toBe(501,);
  });

  test("generates a track and stores it as a chat-linked audio asset", async () => {
    const res = await handleAudioGeneration(
      { prompt: "rain on a window", chatId, seconds: 2, provider: fakeProvider.id, },
      db,
      ownerId,
    );

    expect(res.status,).toBe(200,);

    const body = await res.json() as {
      data: { id: string; url: string; filename: string; seconds: number; provider?: string };
    };

    expect(body.data.id,).toBeTruthy();
    expect(body.data.seconds,).toBe(2,);
    expect(body.data.url,).toContain(body.data.id,);
    expect(body.data.provider,).toBe(fakeProvider.id,);

    const links = await db
      .selectFrom("asset_links",)
      .select(["entity_type", "entity_id",],)
      .where("asset_id", "=", body.data.id,)
      .execute();

    expect(links.some((l,) => l.entity_type === "chat" && l.entity_id === chatId),).toBe(true,);
  });

  describe("voice fields", () => {
    let seen: AudioGenRequest[] = [];
    const recordingProvider: AudioProvider = {
      id: "test:voice-fields",
      async generate(request,) {
        seen.push(request,);
        return { ok: true, buffer: Buffer.from("voice-audio",), mimeType: "audio/wav", };
      },
    };

    beforeAll(() => {
      registerAudioProvider(recordingProvider,);
    },);

    beforeEach(() => {
      seen = [];
    },);

    afterAll(() => {
      unregisterAudioProvider(recordingProvider.id,);
    },);

    test("forwards voice, speaker and emotion to the provider", async () => {
      const res = await handleAudioGeneration(
        {
          prompt: "hello",
          provider: recordingProvider.id,
          voice: " af-heart ",
          speaker: "Iria",
          emotion: "warm",
        },
        db,
        ownerId,
      );

      expect(res.status,).toBe(200,);
      expect(seen,).toHaveLength(1,);
      expect(seen[0],).toMatchObject({
        prompt: "hello",
        voice: "af-heart",
        speaker: "Iria",
        emotion: "warm",
      },);
    });

    test("omits fields from the provider request when unset or blank", async () => {
      const res = await handleAudioGeneration(
        { prompt: "hello", provider: recordingProvider.id, voice: "   ", },
        db,
        ownerId,
      );

      expect(res.status,).toBe(200,);
      expect(seen,).toHaveLength(1,);
      expect("voice" in seen[0]!,).toBe(false,);
      expect("speaker" in seen[0]!,).toBe(false,);
      expect("emotion" in seen[0]!,).toBe(false,);
    });

    test("400s on non-string or over-long fields before provider dispatch", async () => {
      const invalidBodies: unknown[] = [
        { prompt: "hello", provider: recordingProvider.id, voice: 42, },
        { prompt: "hello", provider: recordingProvider.id, speaker: "x".repeat(129,), },
        { prompt: "hello", provider: recordingProvider.id, emotion: "x".repeat(129,), },
      ];

      for (const body of invalidBodies) {
        const res = await handleAudioGeneration(body, db, ownerId,);
        expect(res.status,).toBe(400,);
      }

      expect(seen,).toEqual([],);
    });
  });

  describe("workflow selection", () => {
    const configuredWorkflow = "test-configured-audio-workflow";
    let seen: Array<string | undefined> = [];
    let selectedUserId = "";
    const recordingProvider: AudioProvider = {
      id: `comfyui:${configuredWorkflow}`,
      async generate(request,) {
        seen.push((request as AudioGenRequest & { workflow?: string }).workflow,);
        return { ok: true, buffer: Buffer.from("recorded-audio",), mimeType: "audio/wav", };
      },
    };

    const selectedWorkflow = STORED_AUDIO_WORKFLOW;

    beforeAll(async () => {
      selectedUserId = uid();
      await insertUsers(db, `${selectedUserId}-user`, "Workflow User", {
        id: selectedUserId,
        settings: JSON.stringify({ workflowSelections: { "audio.generate": selectedWorkflow, }, },),
      },);

      registerAudioProvider(recordingProvider,);
    },);

    beforeEach(() => {
      seen = [];
    },);

    afterAll(() => {
      unregisterAudioProvider(recordingProvider.id,);
    },);

    test("an explicit body workflow wins over the stored selection", async () => {
      const configBefore = JSON.stringify(loadConfig().generation.providers.audio,);
      const res = await handleAudioGeneration(
        { prompt: "rain", provider: recordingProvider.id, workflow: "body:audio-workflow", },
        db,
        selectedUserId,
      );

      expect(res.status,).toBe(200,);
      expect(seen,).toEqual(["body:audio-workflow",],);
      expect(JSON.stringify(loadConfig().generation.providers.audio,),).toBe(configBefore,);
    });

    test("a stored selection reaches the provider when the body omits a workflow", async () => {
      const res = await handleAudioGeneration(
        { prompt: "rain", provider: recordingProvider.id, },
        db,
        selectedUserId,
      );

      expect(res.status,).toBe(200,);
      expect(seen,).toEqual([selectedWorkflow,],);
      expect(seen[0],).not.toBe(configuredWorkflow,);
    });
  });
});
