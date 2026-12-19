// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for blender-gen-route.ts — idempotencyKey passthrough and the
 * capability-unavailable (501) mapping.
 *
 * Scope: route-boundary behavior only. The dispatch seam is mocked so no
 * honkbox I/O occurs.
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
import type * as blenderGenRoute from "./blender-gen-route";
import * as realBlenderDispatch from "./honkbox-blender-dispatch";

/** Dispatch calls captured at the route boundary. */
const dispatchCalls: Array<Record<string, unknown>> = [];
/** When set, the mocked dispatch throws this (failure paths). */
let dispatchError: Error | null = null;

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

  mock.module("./honkbox-blender-dispatch", () => ({
    ...realBlenderDispatch,
    honkboxBlenderTarget: async () => ({
      endpoint: { baseUrl: "http://127.0.0.1:9/v1", },
      probe: {},
    }),
    dispatchHonkboxBlenderJob: async (opts: Record<string, unknown>,) => {
      dispatchCalls.push(opts,);
      if (dispatchError) { throw dispatchError; }
      return { ok: true, asset: mockAsset, artifactId: "art-1", sizeBytes: 1, };
    },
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

describeOrSkip("handleBlenderGeneration — idempotencyKey and status mapping", () => {
  beforeEach(() => {
    dispatchCalls.length = 0;
    dispatchError = null;
  },);

  it("forwards idempotencyKey to dispatch when supplied", async () => {
    const res = await handleBlenderGeneration(
      makeBody({ idempotencyKey: "key-1", },),
      await migratedDb(),
      "test-user",
    );

    expect(res.status,).toBe(200,);
    expect(dispatchCalls,).toHaveLength(1,);
    expect(dispatchCalls[0]!["idempotencyKey"],).toBe("key-1",);
  });

  it("omits idempotencyKey from dispatch when absent", async () => {
    const res = await handleBlenderGeneration(makeBody(), await migratedDb(), "test-user",);
    expect(res.status,).toBe(200,);
    expect(dispatchCalls,).toHaveLength(1,);
    expect("idempotencyKey" in (dispatchCalls[0] as object),).toBe(false,);
  });

  it("returns 400 for a malformed idempotencyKey without dispatching", async () => {
    for (const bad of ["", "x".repeat(129,), 42,]) {
      dispatchCalls.length = 0;
      const res = await handleBlenderGeneration(
        makeBody({ idempotencyKey: bad, },),
        await migratedDb(),
        "test-user",
      );

      expect(res.status,).toBe(400,);
      expect(dispatchCalls,).toHaveLength(0,);
    }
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

  it("keeps 502 for genuine transport failures", async () => {
    dispatchError = new Error("socket hang up",);
    const res = await handleBlenderGeneration(makeBody(), await migratedDb(), "test-user",);
    expect(res.status,).toBe(502,);
  });
},);

describeOrSkip("handleBlenderGeneration — messageId ownership", () => {
  beforeEach(() => {
    dispatchCalls.length = 0;
    dispatchError = null;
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
      expect(dispatchCalls,).toHaveLength(0,);
    } finally {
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
      expect(dispatchCalls,).toHaveLength(0,);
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
      expect(dispatchCalls,).toHaveLength(0,);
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
      expect(dispatchCalls,).toHaveLength(1,);
      expect(dispatchCalls[0]!["links"],).toContainEqual({
        entityType: "message",
        entityId: "own-msg",
        label: "generated",
      },);

      expect(dispatchCalls[0]!["links"],).toContainEqual({
        entityType: "chat",
        entityId: "own-chat",
        label: "generated",
      },);
    } finally {
      await db.destroy();
    }
  });
},);
