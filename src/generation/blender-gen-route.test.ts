// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for blender-gen-route.ts - backend resolution, idempotencyKey
 * passthrough and the dispatch status mapping.
 */
import { beforeEach, expect, it, mock, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../test-utils/isolate-only";
// Capture real modules before mocking so each mock re-exposes the module's
// other exports; see image-gen-route.test.ts for the leak rationale.
import type { Kysely, } from "kysely";
import * as realConfigLoad from "../config/load";
import { MessageRole, } from "../db/enums";
import type { DB, } from "../db/schema";
import { HonkboxBlenderUnavailableError, } from "../integrations/honkbox/blender";
import { HonkboxCapabilityUnavailableError, } from "../integrations/honkbox/provider";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActors, insertChats, insertMessages, } from "../test-utils/insert-helpers";
import * as realBlenderBackend from "./blender-backend";
import type * as blenderGenRoute from "./blender-gen-route";
import { setGenerationHeld, } from "./global-hold";

/** Submit calls captured at the backend boundary. */
const submitCalls: Array<Record<string, unknown>> = [];
/** Collect calls captured at the backend boundary. */
const collectCalls: Array<Record<string, unknown>> = [];
/** When set, the mocked submit throws this (failure paths). */
let dispatchError: Error | null = null;
/** When set, backend resolution refuses with this reason. */
let resolveReason: string | null = null;
/** Backend id the fake reports; the route must not branch on it. */
let backendId: "honkbox" | "local" = "honkbox";

const mockAsset = {
  id: "asset-1",
  filename: "job.glb",
  mime_type: "model/gltf-binary",
};

let handleBlenderGeneration: typeof blenderGenRoute.handleBlenderGeneration;

if (ISOLATED) {
  mock.module("../config/load", () => ({
    ...realConfigLoad,
    loadConfig: () => ({ assets: { uploadDir: "/tmp", }, }),
  }),);

  mock.module("./blender-backend", () => ({
    ...realBlenderBackend,
    resolveBlenderBackend: async () =>
      resolveReason === null
        ? {
          ok: true,
          backend: {
            id: backendId,
            capabilities: async () => ({ available: true, }),
            submit: async (_request: unknown, options: Record<string, unknown>,) => {
              submitCalls.push(options,);
              if (dispatchError) { throw dispatchError; }
              return { jobId: "job-1", };
            },
            collect: async (_jobId: string, options: Record<string, unknown>,) => {
              collectCalls.push(options,);
              return { ok: true, asset: mockAsset, artifactId: "art-1", sizeBytes: 1, };
            },
            cancel: async () => false,
          },
        }
        : { ok: false, reason: resolveReason, },
  }),);

  ({ handleBlenderGeneration, } = await import("./blender-gen-route"));
}

/**
 * A freshly migrated test database; the route never touches it here (no
 * chatId, so no access check) but the handle is required.
 */
async function migratedDb(): Promise<Kysely<DB>> {
  const { db, } = await createTestDb();
  return db;
}

/**
 * @param overrides - fields merged over the minimal Blender body
 */
function makeBody(overrides?: Record<string, unknown>,) {
  return {
    manifest: 1,
    input: { asset_id: "a".repeat(64,), sha256: "b".repeat(64,), },
    stages: [{ kind: "render", },],
    output: { format: "glb", },
    ...overrides,
  };
}

describeOrSkip("handleBlenderGeneration - backend resolution and status mapping", () => {
  beforeEach(() => {
    submitCalls.length = 0;
    collectCalls.length = 0;
    dispatchError = null;
    resolveReason = null;
    backendId = "honkbox";
  },);

  it("forwards idempotencyKey to submit when supplied", async () => {
    const res = await handleBlenderGeneration(
      makeBody({ idempotencyKey: "key-1", },),
      await migratedDb(),
      "test-user",
    );

    expect(res.status,).toBe(200,);
    expect(submitCalls,).toHaveLength(1,);
    expect(submitCalls[0]!["idempotencyKey"],).toBe("key-1",);
  });

  it("omits idempotencyKey from submit when absent", async () => {
    const res = await handleBlenderGeneration(makeBody(), await migratedDb(), "test-user",);
    expect(res.status,).toBe(200,);
    expect(submitCalls,).toHaveLength(1,);
    expect("idempotencyKey" in (submitCalls[0] as object),).toBe(false,);
  });

  it("returns 400 for a malformed idempotencyKey without submitting", async () => {
    for (const bad of ["", "x".repeat(129,), 42,]) {
      submitCalls.length = 0;
      const res = await handleBlenderGeneration(
        makeBody({ idempotencyKey: bad, },),
        await migratedDb(),
        "test-user",
      );

      expect(res.status,).toBe(400,);
      expect(submitCalls,).toHaveLength(0,);
    }
  });

  it("returns 501 with the resolution reason when no backend is available", async () => {
    resolveReason = 'Blender generation is disabled (integrations.blender.backend is "none").';
    const res = await handleBlenderGeneration(makeBody(), await migratedDb(), "test-user",);
    expect(res.status,).toBe(501,);
    const body = await res.json() as { error: string };
    expect(body.error,).toContain("disabled",);
    expect(submitCalls,).toHaveLength(0,);
  });

  it("serves a local backend without a 501", async () => {
    backendId = "local";
    const res = await handleBlenderGeneration(makeBody(), await migratedDb(), "test-user",);
    expect(res.status,).toBe(200,);
    expect(collectCalls,).toHaveLength(1,);
  });

  it("maps HonkboxCapabilityUnavailableError to 501", async () => {
    dispatchError = new HonkboxCapabilityUnavailableError('honkbox capability "blender" is not available',);
    const res = await handleBlenderGeneration(makeBody(), await migratedDb(), "test-user",);
    expect(res.status,).toBe(501,);
  });

  it("maps HonkboxBlenderUnavailableError to 400", async () => {
    dispatchError = new HonkboxBlenderUnavailableError("invalid honkbox Blender request",);
    const res = await handleBlenderGeneration(makeBody(), await migratedDb(), "test-user",);
    expect(res.status,).toBe(400,);
  });

  it("maps a local invalid request to 400", async () => {
    dispatchError = new realBlenderBackend.BlenderBackendInvalidRequestError(
      'local Blender backend does not support stage "attach_texture" yet',
    );

    const res = await handleBlenderGeneration(makeBody(), await migratedDb(), "test-user",);
    expect(res.status,).toBe(400,);
  });

  it("maps a vanished local backend to 501", async () => {
    dispatchError = new realBlenderBackend.BlenderBackendUnavailableError("Blender binary disappeared",);
    const res = await handleBlenderGeneration(makeBody(), await migratedDb(), "test-user",);
    expect(res.status,).toBe(501,);
  });

  it("keeps 502 for genuine transport failures", async () => {
    dispatchError = new Error("socket hang up",);
    const res = await handleBlenderGeneration(makeBody(), await migratedDb(), "test-user",);
    expect(res.status,).toBe(502,);
  });
},);

describeOrSkip("handleBlenderGeneration - messageId ownership", () => {
  beforeEach(() => {
    submitCalls.length = 0;
    collectCalls.length = 0;
    dispatchError = null;
    resolveReason = null;
  },);

  async function seededDb(): Promise<Kysely<DB>> {
    const { db, } = await createTestDb();
    for (const id of ["owner-user", "other-user",]) {
      await db.insertInto("users",).values({
        id,
        username: id,
        display_name: id,
        role: "solo",
        status: "active",
        settings: "{}",
      },).execute();
    }

    await insertChats(db, "Own chat", "owner-user", { id: "own-chat", } as never,);
    await insertActors(db, "Owner", {
      id: "owner-actor",
      user_id: "owner-user",
      owner_id: "owner-user",
    } as never,);

    await insertMessages(db, "own-chat", "owner-actor", MessageRole.Assistant, "hello", {
      id: "own-msg",
    },);

    await insertChats(db, "Other chat", "other-user", { id: "other-chat", } as never,);
    await insertActors(db, "Other", {
      id: "other-actor",
      user_id: "other-user",
      owner_id: "other-user",
    } as never,);

    await insertMessages(db, "other-chat", "other-actor", MessageRole.Assistant, "private", {
      id: "other-msg",
    },);

    return db;
  }

  it("refuses a foreign messageId without chatId before dispatch", async () => {
    const db = await seededDb();
    try {
      const res = await handleBlenderGeneration(
        makeBody({ messageId: "other-msg", },),
        db,
        "owner-user",
      );

      expect(res.status,).toBe(403,);
      expect(submitCalls,).toHaveLength(0,);
    } finally {
      await db.destroy();
    }
  });

  it("refuses a paused chat after auth without dispatching", async () => {
    const db = await seededDb();
    try {
      await db.updateTable("chats",).set({ story_state: JSON.stringify({ isPaused: true, },), },)
        .where("id", "=", "own-chat",).execute();

      const paused = await handleBlenderGeneration(
        makeBody({ chatId: "own-chat", },),
        db,
        "owner-user",
      );

      expect(paused.status,).toBe(409,);
      expect((await paused.json() as { error: string }).error,).toBe("Chat is paused - resume to generate",);
      expect(submitCalls,).toHaveLength(0,);
      expect(collectCalls,).toHaveLength(0,);

      const foreign = await handleBlenderGeneration(
        makeBody({ chatId: "own-chat", },),
        db,
        "other-user",
      );

      expect(foreign.status,).toBe(403,);
      expect(submitCalls,).toHaveLength(0,);

      await db.updateTable("chats",).set({ story_state: "{}", },).where("id", "=", "own-chat",).execute();
      const unpaused = await handleBlenderGeneration(
        makeBody({ chatId: "own-chat", },),
        db,
        "owner-user",
      );

      expect(unpaused.status,).toBe(200,);
      expect(submitCalls,).toHaveLength(1,);
    } finally {
      await db.destroy();
    }
  });

  it("checks chat authorization before the global hold", async () => {
    const db = await seededDb();
    try {
      await setGenerationHeld(db, true,);

      const foreign = await handleBlenderGeneration(
        makeBody({ chatId: "own-chat", },),
        db,
        "other-user",
      );

      expect(foreign.status,).toBe(403,);
      expect(submitCalls,).toHaveLength(0,);

      const owned = await handleBlenderGeneration(
        makeBody({ chatId: "own-chat", },),
        db,
        "owner-user",
      );

      expect(owned.status,).toBe(409,);
      expect((await owned.json() as { error: string }).error,).toBe(
        "Generation is paused by the operator - try again later",
      );

      const unlinked = await handleBlenderGeneration(makeBody(), db, "owner-user",);
      expect(unlinked.status,).toBe(409,);
      expect(submitCalls,).toHaveLength(0,);
    } finally {
      await setGenerationHeld(db, false,);
      await db.destroy();
    }
  });

  it("returns 404 for an unknown messageId without dispatching", async () => {
    const db = await seededDb();
    try {
      const res = await handleBlenderGeneration(
        makeBody({ messageId: "no-such-msg", },),
        db,
        "owner-user",
      );

      expect(res.status,).toBe(404,);
      expect(submitCalls,).toHaveLength(0,);
    } finally {
      await db.destroy();
    }
  });

  it("returns 400 when chatId and messageId disagree without dispatching", async () => {
    const db = await seededDb();
    try {
      const res = await handleBlenderGeneration(
        makeBody({ messageId: "other-msg", chatId: "own-chat", },),
        db,
        "owner-user",
      );

      expect(res.status,).toBe(400,);
      expect(submitCalls,).toHaveLength(0,);
    } finally {
      await db.destroy();
    }
  });

  it("proceeds for an owned messageId and links the resolved chat", async () => {
    const db = await seededDb();
    try {
      const res = await handleBlenderGeneration(
        makeBody({ messageId: "own-msg", },),
        db,
        "owner-user",
      );

      expect(res.status,).toBe(200,);
      expect(collectCalls,).toHaveLength(1,);
      expect(collectCalls[0]!["links"],).toContainEqual({
        entityType: "message",
        entityId: "own-msg",
        label: "generated",
      },);

      expect(collectCalls[0]!["links"],).toContainEqual({
        entityType: "chat",
        entityId: "own-chat",
        label: "generated",
      },);
    } finally {
      await db.destroy();
    }
  });
},);
