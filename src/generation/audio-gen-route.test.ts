/**
 * Tests for POST /api/v1/generation/audio/ambient guard branches.
 *
 * Scope: auth, chat ownership (IDOR), and request validation. The success
 * path (provider dispatch + asset persistence) is exercised end to end by
 * the template-apply test, which routes through this handler.
 */
import { afterAll, beforeAll, describe, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { mkdirSync, mkdtempSync, rmSync, } from "node:fs";
import { join, } from "node:path";
import * as realConfigLoad from "../config/load";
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
import { ISOLATED, } from "../test-utils/isolate-only";
import { uid, } from "../utils";
import { handleAmbientGeneration as realHandleAmbientGeneration, } from "./audio-gen-route";
import type * as audioGenRoute from "./audio-gen-route";
import * as realAmbient from "./audio/ambient";

/** Upload-dir override for the quota case; unset means the real config. */
let testUploadDir: string | undefined;
/** generateAmbient dispatches observed by the isolated spy. */
let ambientCalls = 0;
let handleAmbientGeneration: typeof audioGenRoute.handleAmbientGeneration = realHandleAmbientGeneration;

const realLoadConfig = realConfigLoad.loadConfig;

if (ISOLATED) {
  mock.module("../config/load", () => ({
    ...realConfigLoad,
    loadConfig: () => {
      const config = realLoadConfig();
      return testUploadDir
        ? { ...config, assets: { ...config.assets, uploadDir: testUploadDir, }, }
        : config;
    },
  }),);

  const realGenerateAmbient = realAmbient.generateAmbient;
  mock.module("./audio/ambient", () => ({
    ...realAmbient,
    generateAmbient: async (...args: Parameters<typeof realAmbient.generateAmbient>) => {
      ambientCalls += 1;
      return realGenerateAmbient(...args,);
    },
  }),);

  ({ handleAmbientGeneration, } = await import("./audio-gen-route"));
}

describe("handleAmbientGeneration", () => {
  let db: Kysely<DB>;
  let ownerId = "";
  let chatId = "";
  let strangerId = "";

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());

    ownerId = uid();
    strangerId = uid();
    chatId = uid();

    await insertUsers(db, `${ownerId}-user`, "Owner", { id: ownerId, } as never,);
    await insertUsers(db, `${strangerId}-user`, "Stranger", { id: strangerId, } as never,);
    await insertActors(db, "Owner", { id: ownerId, actor_type: "user", user_id: ownerId, } as never,);
    await insertChats(db, "Ambient Chat", ownerId, { id: chatId, } as never,);
    await insertChatParticipants(db, chatId, ownerId, { role_in_chat: "owner", } as never,);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("401s an unauthenticated caller before touching the database", async () => {
    const res = await handleAmbientGeneration({ tags: ["rain",], }, db, undefined,);
    expect(res.status,).toBe(401,);
  });

  test("400s a non-object body instead of throwing", async () => {
    for (const body of [null, "rain", 42, ["rain",],]) {
      const res = await handleAmbientGeneration(body, db, ownerId,);
      expect(res.status,).toBe(400,);
    }
  });

  test("400s on empty, over-long, or non-string tags", async () => {
    for (const tags of [[], new Array(9,).fill("rain",), [42,],]) {
      const res = await handleAmbientGeneration({ tags, }, db, ownerId,);
      expect(res.status,).toBe(400,);
    }
  });

  test("400s on out-of-range duration and intensity", async () => {
    expect((await handleAmbientGeneration({ tags: ["rain",], duration_sec: 0, }, db, ownerId,)).status,).toBe(400,);
    expect((await handleAmbientGeneration({ tags: ["rain",], duration_sec: 9_999, }, db, ownerId,)).status,).toBe(400,);
    expect((await handleAmbientGeneration({ tags: ["rain",], intensity: 1.5, }, db, ownerId,)).status,).toBe(400,);
    expect((await handleAmbientGeneration({ tags: ["rain",], intensity: -1, }, db, ownerId,)).status,).toBe(400,);
  });

  test("400s on non-numeric or non-finite numeric fields", async () => {
    for (
      const extra of [
        { duration_sec: "30", },
        { duration_sec: Number.NaN, },
        { intensity: Number.POSITIVE_INFINITY, },
        { seed: "rain", },
        { seed: Number.NaN, },
      ]
    ) {
      const res = await handleAmbientGeneration({ tags: ["rain",], ...extra, }, db, ownerId,);
      expect(res.status,).toBe(400,);
      const body = await res.json() as { error: string };
      expect(body.error,).toContain("Invalid request field",);
    }
  });

  test("400s on a non-object body and non-array tags", async () => {
    for (const body of [null, undefined, 42, "rain", [],] as unknown[]) {
      const res = await handleAmbientGeneration(body, db, ownerId,);
      expect(res.status,).toBe(400,);
    }

    const badTags = await handleAmbientGeneration({ tags: "rain", }, db, ownerId,);
    expect(badTags.status,).toBe(400,);
  });

  test("403s when the caller has no access to the linked chat", async () => {
    const res = await handleAmbientGeneration({ tags: ["rain",], chatId, }, db, strangerId,);
    expect(res.status,).toBe(403,);
  });

  test("global hold never masks a chat refusal and refuses an authorized start", async () => {
    const { setConfig, } = await import("../admin/config");
    const { GENERATION_PAUSED_KEY, } = await import("./global-hold");
    await setConfig(db, GENERATION_PAUSED_KEY, "true", "test pause",);
    try {
      const foreign = await handleAmbientGeneration({ tags: ["rain",], chatId, }, db, strangerId,);
      expect(foreign.status,).toBe(403,);

      const held = await handleAmbientGeneration({ tags: ["rain",], }, db, ownerId,);
      expect(held.status,).toBe(409,);
      const json = await held.json() as { error: string };
      expect(json.error,).toBe("Generation is paused by the operator - try again later",);
    } finally {
      await setConfig(db, GENERATION_PAUSED_KEY, "false", "test resume",);
    }
  });

  test("409s a paused chat after auth and before quota or persist work", async () => {
    await db.updateTable("chats",).set({ story_state: JSON.stringify({ isPaused: true, },), },)
      .where("id", "=", chatId,).execute();

    await insertInstanceStorageBudgets(db, {
      asset_class: StorageBudgetScope.Audio,
      hard_limit_bytes: 1,
    },);

    const assetsBefore = await db.selectFrom("assets",).select("id",).execute();
    try {
      const paused = await handleAmbientGeneration({ tags: ["rain",], chatId, }, db, ownerId,);
      expect(paused.status,).toBe(409,);
      expect((await paused.json() as { error: string }).error,).toBe("Chat is paused - resume to generate",);
      const assetsAfter = await db.selectFrom("assets",).select("id",).execute();
      expect(assetsAfter,).toHaveLength(assetsBefore.length,);

      const foreign = await handleAmbientGeneration({ tags: ["rain",], chatId, }, db, strangerId,);
      expect(foreign.status,).toBe(403,);

      await db.updateTable("chats",).set({ story_state: "{}", },).where("id", "=", chatId,).execute();
      const unpaused = await handleAmbientGeneration({ tags: [], chatId, }, db, ownerId,);
      expect(unpaused.status,).toBe(400,);
    } finally {
      await db.updateTable("chats",).set({ story_state: "{}", },).where("id", "=", chatId,).execute();
      await db.deleteFrom("instance_storage_budgets",)
        .where("asset_class", "=", StorageBudgetScope.Audio,).execute();
    }
  });

  test("400s for an unknown provider id after passing validation", async () => {
    const res = await handleAmbientGeneration({ tags: ["rain",], provider: "nope", }, db, ownerId,);
    expect(res.status,).toBe(400,);
  });

  if (ISOLATED) {
    test("refuses a full audio budget before dispatching the provider", async () => {
      mkdirSync(".tmp", { recursive: true, },);
      const uploadDir = mkdtempSync(join(".tmp", "audio-storage-guard-",),);
      testUploadDir = uploadDir;
      const ambientBefore = ambientCalls;
      try {
        await insertInstanceStorageBudgets(db, {
          asset_class: StorageBudgetScope.Audio,
          hard_limit_bytes: 1,
        },);

        const assetsBefore = await db.selectFrom("assets",).select("id",).execute();

        const res = await handleAmbientGeneration({ tags: ["rain",], duration_sec: 1, }, db, ownerId,);

        expect([429, 507,],).toContain(res.status,);
        expect(ambientCalls,).toBe(ambientBefore,);
        expect(await db.selectFrom("assets",).select("id",).execute(),).toEqual(assetsBefore,);
        expect(assetsBefore,).toHaveLength(0,);
      } finally {
        testUploadDir = undefined;
        rmSync(uploadDir, { recursive: true, force: true, },);
      }
    });
  }
});
