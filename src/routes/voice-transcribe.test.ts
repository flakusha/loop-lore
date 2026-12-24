import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../config/schema";
import { createConfigSchema, } from "../config/schema-class";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActors, insertChats, insertUsers, } from "../test-utils/insert-helpers";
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
      voiceTranscribeRoutes({ database: db, config, }, "/api", {
        transcribe: stub,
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
});
