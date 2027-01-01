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
import { StorageBudgetScope, } from "../db/enums";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertInstanceStorageBudgets,
  insertUsers,
} from "../test-utils/insert-helpers";
import { uid, } from "../utils";
import { handleAudioGeneration, handleAudioVoices, } from "./audio-prompt-route";
import type { AudioGenRequest, AudioProvider, } from "./audio/types";
import { registerAudioProvider, unregisterAudioProvider, } from "./audio/types";

import { TTS_INPUT_MAX_CHARS, } from "./audio-prompt-profiles";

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

  test("voices 401s an unauthenticated caller", async () => {
    expect((await handleAudioVoices(undefined,)).status,).toBe(401,);
  });

  test("voices returns a string list for an authenticated caller", async () => {
    const res = await handleAudioVoices(ownerId,);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { voices?: unknown };
    expect(Array.isArray(body.voices,),).toBe(true,);
    expect((body.voices as unknown[]).every((v,) => typeof v === "string"),).toBe(true,);
  });

  test("400s on an empty or over-long prompt", async () => {
    expect((await handleAudioGeneration({ prompt: "   ", }, db, ownerId,)).status,).toBe(400,);
    expect((await handleAudioGeneration({ prompt: "x".repeat(2_001,), }, db, ownerId,)).status,).toBe(400,);
  });

  test("400s on out-of-range seconds", async () => {
    expect((await handleAudioGeneration({ prompt: "thunder", seconds: 0, }, db, ownerId,)).status,).toBe(400,);
    expect((await handleAudioGeneration({ prompt: "thunder", seconds: 9_999, }, db, ownerId,)).status,).toBe(400,);
  });

  test("400s on non-numeric or non-finite numeric fields", async () => {
    for (
      const extra of [{ seconds: "30", }, { seconds: Number.NaN, }, { seed: "1", }, {
        seed: Number.POSITIVE_INFINITY,
      },]
    ) {
      const res = await handleAudioGeneration({ prompt: "thunder", ...extra, }, db, ownerId,);
      expect(res.status,).toBe(400,);
      const body = await res.json() as { error: string };
      expect(body.error,).toContain("Invalid request field",);
    }
  });

  test("400s on a non-object body", async () => {
    for (const body of [null, undefined, 42, "thunder", [],] as unknown[]) {
      const res = await handleAudioGeneration(body, db, ownerId,);
      expect(res.status,).toBe(400,);
    }
  });

  test("403s when the caller has no access to the linked chat", async () => {
    const res = await handleAudioGeneration({ prompt: "thunder", chatId, }, db, strangerId,);
    expect(res.status,).toBe(403,);
  });

  test("409s a paused chat after auth and before quota or provider work", async () => {
    let providerCalls = 0;
    const counting: AudioProvider = {
      id: "test:paused-counted",
      async generate(request,) {
        providerCalls += 1;
        return { ok: true, buffer: Buffer.from(`fake-audio:${request.prompt}`,), mimeType: "audio/wav", };
      },
    };

    registerAudioProvider(counting,);
    await db.updateTable("chats",).set({ story_state: JSON.stringify({ isPaused: true, },), },)
      .where("id", "=", chatId,).execute();

    await insertInstanceStorageBudgets(db, {
      asset_class: StorageBudgetScope.Audio,
      hard_limit_bytes: 1,
    },);

    try {
      const paused = await handleAudioGeneration(
        { prompt: "rain on a window", chatId, seconds: 2, provider: counting.id, },
        db,
        ownerId,
      );

      expect(paused.status,).toBe(409,);
      expect((await paused.json() as { error: string }).error,).toBe("Chat is paused - resume to generate",);
      expect(providerCalls,).toBe(0,);

      const foreign = await handleAudioGeneration(
        { prompt: "rain on a window", chatId, provider: counting.id, },
        db,
        strangerId,
      );

      expect(foreign.status,).toBe(403,);
      expect(providerCalls,).toBe(0,);

      await db.updateTable("chats",).set({ story_state: "{}", },).where("id", "=", chatId,).execute();
      const unpaused = await handleAudioGeneration(
        { prompt: "   ", chatId, provider: counting.id, },
        db,
        ownerId,
      );

      expect(unpaused.status,).toBe(400,);
      expect(providerCalls,).toBe(0,);
    } finally {
      await db.updateTable("chats",).set({ story_state: "{}", },).where("id", "=", chatId,).execute();
      await db.deleteFrom("instance_storage_budgets",)
        .where("asset_class", "=", StorageBudgetScope.Audio,).execute();

      unregisterAudioProvider(counting.id,);
    }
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

  test("refuses a full audio budget before dispatching the provider", async () => {
    let providerCalls = 0;
    const counting: AudioProvider = {
      id: "test:quota-counted",
      async generate(request,) {
        providerCalls += 1;
        return { ok: true, buffer: Buffer.from(`fake-audio:${request.prompt}`,), mimeType: "audio/wav", };
      },
    };

    registerAudioProvider(counting,);

    try {
      await insertInstanceStorageBudgets(db, {
        asset_class: StorageBudgetScope.Audio,
        hard_limit_bytes: 1,
      },);

      const res = await handleAudioGeneration(
        { prompt: "rain on a window", seconds: 2, provider: counting.id, },
        db,
        ownerId,
      );

      expect([429, 507,],).toContain(res.status,);
      expect(providerCalls,).toBe(0,);
    } finally {
      await db.deleteFrom("instance_storage_budgets",)
        .where("asset_class", "=", StorageBudgetScope.Audio,)
        .execute();

      unregisterAudioProvider(counting.id,);
    }
  });

  test("400s on a malformed voice block", async () => {
    const badShape = await handleAudioGeneration(
      { prompt: "hi", voice: "loud", } as never,
      db,
      ownerId,
    );

    expect(badShape.status,).toBe(400,);

    const badField = await handleAudioGeneration(
      { prompt: "hi", voice: { speaker: 7, }, } as never,
      db,
      ownerId,
    );

    expect(badField.status,).toBe(400,);
  });

  test("threads the voice block to the provider", async () => {
    let seen: AudioGenRequest | undefined;
    const recorder: AudioProvider = {
      id: "test:voice-recorder",
      async generate(request,) {
        seen = request;
        return { ok: true, buffer: Buffer.from("voice",), mimeType: "audio/wav", };
      },
    };

    registerAudioProvider(recorder,);

    try {
      const res = await handleAudioGeneration(
        { prompt: "hello", provider: recorder.id, voice: { speaker: "af-bella", emotion: "happy", }, },
        db,
        ownerId,
      );

      expect(res.status,).toBe(200,);
      expect(seen?.voice?.speaker,).toBe("af-bella",);
      expect(seen?.voice?.emotion,).toBe("happy",);
    } finally {
      unregisterAudioProvider(recorder.id,);
    }
  });

  test("400s TTS input over the limit before provider resolution or dispatch", async () => {
    let providerCalls = 0;
    const recorder: AudioProvider = {
      id: "test:tts-limit-recorder",
      async generate() {
        providerCalls += 1;
        return { ok: true, buffer: Buffer.from("tts",), mimeType: "audio/wav", };
      },
    };

    registerAudioProvider(recorder,);
    const over = "x".repeat(TTS_INPUT_MAX_CHARS + 1,);

    try {
      for (
        const extra of [
          { subtype: "tts" as const, },
          { voice: { speaker: "af-bella", }, },
        ]
      ) {
        const res = await handleAudioGeneration(
          { prompt: over, provider: recorder.id, ...extra, },
          db,
          ownerId,
        );

        expect(res.status,).toBe(400,);
        const body = await res.json() as { error: string };
        expect(body.error,).toContain(String(TTS_INPUT_MAX_CHARS,),);
      }

      // Over-limit TTS input is rejected before provider resolution: an unknown
      // provider id still reports the limit instead of an unknown-provider error.
      const unknown = await handleAudioGeneration(
        { prompt: over, provider: "nope", subtype: "tts", },
        db,
        ownerId,
      );

      expect(unknown.status,).toBe(400,);
      const unknownBody = await unknown.json() as { error: string };
      expect(unknownBody.error,).toContain(String(TTS_INPUT_MAX_CHARS,),);
      expect(providerCalls,).toBe(0,);

      // Whitespace padding cannot smuggle a raw over-limit prompt past the cap.
      const padded = await handleAudioGeneration(
        { prompt: `      ${"x".repeat(TTS_INPUT_MAX_CHARS - 5,)}`, provider: recorder.id, subtype: "tts", },
        db,
        ownerId,
      );

      expect(padded.status,).toBe(400,);
      const paddedBody = await padded.json() as { error: string };
      expect(paddedBody.error,).toContain(String(TTS_INPUT_MAX_CHARS,),);
      expect(providerCalls,).toBe(0,);
    } finally {
      unregisterAudioProvider(recorder.id,);
    }
  });

  test("accepts subtype tts input exactly at the limit verbatim", async () => {
    let seen: AudioGenRequest | undefined;
    const recorder: AudioProvider = {
      id: "test:tts-at-limit-recorder",
      async generate(request,) {
        seen = request;
        return { ok: true, buffer: Buffer.from("tts",), mimeType: "audio/wav", };
      },
    };

    registerAudioProvider(recorder,);
    const atLimit = "abcd".repeat(TTS_INPUT_MAX_CHARS / 4,);

    try {
      const res = await handleAudioGeneration(
        { prompt: atLimit, subtype: "tts", provider: recorder.id, },
        db,
        ownerId,
      );

      expect(res.status,).toBe(200,);
      expect(seen?.prompt,).toBe(atLimit,);
      expect(seen?.prompt.length,).toBe(TTS_INPUT_MAX_CHARS,);
    } finally {
      unregisterAudioProvider(recorder.id,);
    }
  });

  test("keeps the 1..2000 prompt cap for non-TTS requests", async () => {
    const over = await handleAudioGeneration(
      { prompt: "x".repeat(2_001,), provider: fakeProvider.id, },
      db,
      ownerId,
    );

    expect(over.status,).toBe(400,);
    const overBody = await over.json() as { error: string };
    expect(overBody.error,).toBe("prompt must be 1..2000 characters",);

    const atCap = await handleAudioGeneration(
      { prompt: "abcd".repeat(500,), provider: fakeProvider.id, },
      db,
      ownerId,
    );

    expect(atCap.status,).toBe(200,);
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
