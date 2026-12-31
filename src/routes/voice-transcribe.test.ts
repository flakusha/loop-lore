import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import { createConfigSchema, } from "../config/schema-class";
import type { DB, } from "../db/schema";
import { unregisterAudioProvider, } from "../generation/audio/types";
import { type HonkboxProbeResult, parseHonkboxCapabilities, } from "../integrations/honkbox/capabilities";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertUsers,
} from "../test-utils/insert-helpers";
import { uid, } from "../utils";
import { type VoiceTranscribeFn, voiceTranscribeRoutes, } from "./voice-transcribe";

const BASE = "http://localhost";

type TestDb = Awaited<ReturnType<typeof createTestDb>>;

/**
 * Build the derived-context app (userId/userRole) around the route, with an
 * injected STT stub so no real honkbox/mic is involved.
 * @param db
 * @param config
 * @param userId
 * @param stub
 */
function makeApp(
  db: Kysely<DB>,
  config: Config,
  userId: string | null,
  stub: VoiceTranscribeFn,
): Elysia {
  return new Elysia({ name: "test-voice-transcribe", },)
    .derive(() => ({ userId, userRole: "user", }))
    .use(
      voiceTranscribeRoutes({
        opts: { database: db, config, },
        prefix: "/api",
        deps: { transcribe: stub, },
      },),
    ) as unknown as Elysia;
}

/**
 * @param chatId
 * @param type
 * @param size
 */
function uploadRequest(chatId: string, type: string, size: number,): Request {
  const form = new FormData();
  const ext = type.split("/",)[1] ?? "bin";
  form.append("file", new File([new Uint8Array(size,),], `note.${ext}`, { type, },),);

  return new Request(`${BASE}/api/chats/${chatId}/voice-notes/transcribe`, {
    method: "POST",
    body: form,
  },);
}

describe("voiceTranscribeRoutes", () => {
  let db: Kysely<DB>;
  let sqlite: TestDb["sqlite"];
  let ownerId: string;
  let participantId: string;
  let config: Config;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, sqlite, } = await createTestDb());
    ownerId = uid();
    await insertUsers(db, "owner", "Owner", { id: ownerId, } as never,);
    await insertActors(db, ownerId, {
      id: ownerId,
      actor_type: "user",
      user_id: ownerId,
      owner_id: ownerId,
      agent_type: "none",
      settings: "{}",
      row_version: 0,
    } as never,);

    await insertChats(db, "Transcribe Chat", ownerId, { id: "chat-1", } as never,);
    await insertChats(db, "Public Transcribe", ownerId, { id: "chat-pub", visibility: "public", } as never,);
    participantId = uid();
    await insertUsers(db, `p-${participantId}`, "Participant", { id: participantId, } as never,);
    await insertActors(db, participantId, {
      id: participantId,
      actor_type: "user",
      user_id: participantId,
      owner_id: participantId,
      agent_type: "none",
      settings: "{}",
      row_version: 0,
    } as never,);

    await insertChatParticipants(db, "chat-pub", participantId, {} as never,);
    config = createConfigSchema().defaults as Config;
  },);

  afterAll(async () => {
    await sqlite.close();
  },);

  test("returns 401 without userId", async () => {
    let called = false;
    const stub: VoiceTranscribeFn = async () => {
      called = true;

      return { ok: true, text: "x", mimeType: "application/json", };
    };

    const app = makeApp(db, config, null, stub,);
    const res = await app.handle(uploadRequest("chat-1", "audio/wav", 10,),);
    expect(res.status,).toBe(401,);
    expect(called,).toBe(false,);
  });

  test("returns 404 for a chat the caller cannot access", async () => {
    const stub: VoiceTranscribeFn = async () => ({
      ok: true,
      text: "x",
      mimeType: "application/json",
    });

    const app = makeApp(db, config, uid(), stub,);
    const res = await app.handle(uploadRequest("chat-1", "audio/wav", 10,),);
    expect(res.status,).toBe(404,);
  });

  test("denies a public-chat non-member with 404 without calling STT", async () => {
    // Public chat: checkChatAccess passes for a stranger, so the denial
    // below is provably the membership gate — the provider is never called.
    let called = false;
    const stub: VoiceTranscribeFn = async () => {
      called = true;

      return { ok: true, text: "x", mimeType: "application/json", };
    };

    const app = makeApp(db, config, uid(), stub,);
    const res = await app.handle(uploadRequest("chat-pub", "audio/wav", 10,),);
    expect(res.status,).toBe(404,);
    expect(called,).toBe(false,);
  });

  test("transcribes for a chat participant (membership passes)", async () => {
    const stub: VoiceTranscribeFn = async () => ({
      ok: true,
      text: "member text",
      mimeType: "application/json",
    });

    const app = makeApp(db, config, participantId, stub,);
    const res = await app.handle(uploadRequest("chat-pub", "audio/wav", 10,),);
    expect(res.status,).toBe(200,);
    expect(((await res.json()) as { transcript: string }).transcript,).toBe("member text",);
  });

  test("transcribes WAV audio and returns the transcript verbatim", async () => {
    const seen: Uint8Array[] = [];
    const stub: VoiceTranscribeFn = async (request,) => {
      seen.push(request.audio,);

      return { ok: true, text: "hello from stub", mimeType: "application/json", };
    };

    const app = makeApp(db, config, ownerId, stub,);
    const res = await app.handle(uploadRequest("chat-1", "audio/wav", 12,),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { transcript: string };
    expect(body.transcript,).toBe("hello from stub",);
    expect(seen.length,).toBe(1,);
    expect(seen[0]!.byteLength,).toBe(12,);
  });

  test("rejects non-WAV audio with 422 without calling STT", async () => {
    let called = false;
    const stub: VoiceTranscribeFn = async () => {
      called = true;

      return { ok: true, text: "x", mimeType: "application/json", };
    };

    const app = makeApp(db, config, ownerId, stub,);
    const res = await app.handle(uploadRequest("chat-1", "audio/webm", 10,),);
    expect(res.status,).toBe(422,);
    expect(called,).toBe(false,);
  });

  test("rejects oversize audio with 422", async () => {
    const stub: VoiceTranscribeFn = async () => ({
      ok: true,
      text: "x",
      mimeType: "application/json",
    });

    const app = makeApp(db, config, ownerId, stub,);
    const res = await app.handle(
      uploadRequest("chat-1", "audio/wav", 5 * 1024 * 1024 + 1,),
    );

    expect(res.status,).toBe(422,);
  });

  test("maps STT failure to a generic secret-free error", async () => {
    const stub: VoiceTranscribeFn = async () => ({
      ok: false,
      error: "Honkbox STT failed: Bearer sk-secret-token refused",
      status: 502,
    });

    const app = makeApp(db, config, ownerId, stub,);
    const res = await app.handle(uploadRequest("chat-1", "audio/wav", 10,),);
    expect(res.status,).toBe(502,);
    const text = await res.text();
    expect(text,).not.toContain("sk-secret",);
    expect(text,).toContain("Transcription failed",);
  });

  test("clamps out-of-range STT failure status to 502", async () => {
    const stub: VoiceTranscribeFn = async () => ({ ok: false, error: "down", status: 999, });
    const app = makeApp(db, config, ownerId, stub,);
    const res = await app.handle(uploadRequest("chat-1", "audio/wav", 10,),);
    expect(res.status,).toBe(502,);
  });

  test("accepts audio/x-wav", async () => {
    const stub: VoiceTranscribeFn = async () => ({ ok: true, text: "xwav", mimeType: "application/json", });
    const app = makeApp(db, config, ownerId, stub,);
    const res = await app.handle(uploadRequest("chat-1", "audio/x-wav", 10,),);
    expect(res.status,).toBe(200,);
    expect(((await res.json()) as { transcript: string }).transcript,).toBe("xwav",);
  });

  test("rejects a non-multipart request with 400", async () => {
    const stub: VoiceTranscribeFn = async () => ({ ok: true, text: "x", mimeType: "application/json", });
    const app = makeApp(db, config, ownerId, stub,);
    const res = await app.handle(
      new Request(`${BASE}/api/chats/chat-1/voice-notes/transcribe`, { method: "POST", body: "raw", },),
    );

    expect(res.status,).toBe(400,);
  });

  test("rejects an empty file with 400", async () => {
    const stub: VoiceTranscribeFn = async () => ({ ok: true, text: "x", mimeType: "application/json", });
    const app = makeApp(db, config, ownerId, stub,);
    const res = await app.handle(uploadRequest("chat-1", "audio/wav", 0,),);
    expect(res.status,).toBe(400,);
  });

  test("rejects a missing file field with 400", async () => {
    const stub: VoiceTranscribeFn = async () => ({ ok: true, text: "x", mimeType: "application/json", });
    const app = makeApp(db, config, ownerId, stub,);
    const form = new FormData();
    form.append("other", "x",);
    const res = await app.handle(
      new Request(`${BASE}/api/chats/chat-1/voice-notes/transcribe`, { method: "POST", body: form, },),
    );

    expect(res.status,).toBe(400,);
  });

  test("defaults to the registry provider (503 when unregistered)", async () => {
    const app = new Elysia({ name: "test-voice-transcribe-default", },).derive(() => ({
      userId: ownerId,
      userRole: "user",
    })).use(voiceTranscribeRoutes({ opts: { database: db, config, }, prefix: "/api", },),) as unknown as Elysia;

    const res = await app.handle(uploadRequest("chat-1", "audio/wav", 10,),);
    expect(res.status,).toBe(503,);
  });

  test("declares 200 and error response schemas", () => {
    const stub: VoiceTranscribeFn = async () => ({ ok: true, text: "x", mimeType: "application/json", });
    const app = makeApp(db, config, ownerId, stub,);
    const route = app.routes.find((r,) => r.path.includes("voice-notes/transcribe",));
    type SchemaMap = Record<string, { properties?: Record<string, { type?: string }> }>;
    const response = route?.hooks?.response as unknown as SchemaMap | undefined;
    expect(response,).toBeDefined();
    expect(Object.keys(response ?? {},),).toEqual(
      expect.arrayContaining(["200", "400", "401", "404", "422", "500", "502",],),
    );

    expect(response?.[200]?.properties?.transcript?.type,).toBe("string",);
  });

  test("lazily ensures stt:honkbox for an autoStart-only endpoint and transcribes", async () => {
    const lazyConfig = structuredClone(config,);
    lazyConfig.generation.autoStart = { honkbox: { enabled: true, port: 29_399, }, };
    const parsed = parseHonkboxCapabilities({
      api_version: "v1",
      features: { audio_cpp: { built: true, stt_families: [], tts_families: [], }, },
    },);

    if (!parsed.ok) { throw new Error(parsed.error,); }
    const probe = (): HonkboxProbeResult => ({
      ok: true,
      capabilities: parsed.capabilities,
      supported: true,
      latencyMs: 0,
    });

    const originalFetch = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL,) => {
      const url = String(input,);
      urls.push(url,);
      if (url.includes("/v1/transcribe",)) {
        return Response.json({ backend_id: "demo", text: "lazy transcript", segments: [], millis: 1, },);
      }

      return Response.json({ data: [], },);
    }) as typeof fetch;

    try {
      const app = new Elysia({ name: "test-voice-transcribe-lazy", },).derive(() => ({
        userId: ownerId,
        userRole: "user",
      })).use(
        voiceTranscribeRoutes({
          opts: { database: db, config: lazyConfig, },
          prefix: "/api",
          deps: { probe, },
        },),
      ) as unknown as Elysia;

      const res = await app.handle(uploadRequest("chat-1", "audio/wav", 10,),);
      expect(res.status,).toBe(200,);
      expect(((await res.json()) as { transcript: string }).transcript,).toBe("lazy transcript",);
      expect(urls.some((url,) => url.includes("/v1/transcribe",)),).toBe(true,);
    } finally {
      globalThis.fetch = originalFetch;
      unregisterAudioProvider("stt:honkbox",);
      unregisterAudioProvider("tts:honkbox",);
    }
  });

  test("lazy ensure with capability off keeps the registry 503", async () => {
    const lazyConfig = structuredClone(config,);
    lazyConfig.generation.autoStart = { honkbox: { enabled: true, port: 29_400, }, };
    const parsed = parseHonkboxCapabilities({
      api_version: "v1",
      features: { audio_cpp: { built: false, stt_families: [], tts_families: [], }, },
    },);

    if (!parsed.ok) { throw new Error(parsed.error,); }
    const probe = (): HonkboxProbeResult => ({
      ok: true,
      capabilities: parsed.capabilities,
      supported: true,
      latencyMs: 0,
    });

    const app = new Elysia({ name: "test-voice-transcribe-lazy-off", },).derive(() => ({
      userId: ownerId,
      userRole: "user",
    })).use(
      voiceTranscribeRoutes({
        opts: { database: db, config: lazyConfig, },
        prefix: "/api",
        deps: { probe, },
      },),
    ) as unknown as Elysia;

    const res = await app.handle(uploadRequest("chat-1", "audio/wav", 10,),);
    expect(res.status,).toBe(503,);
  });
});
