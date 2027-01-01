// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * E2E: Restart / boot reconciliation sweep
 *
 * Boots the app with the durable rows a crashed process leaves behind
 * (journaled video jobs + generation attempts), runs the REAL boot
 * reconciler list (`createBootReconcilers` + `runRestartRecovery` — the
 * exact sequence `src/server/start.ts` runs before serving), and asserts the
 * user-visible outcomes through the API:
 *   - a parked deferred video job resumes (status stays pending/deferred);
 *   - a stale in-flight video job fails closed with INTERRUPTED_BY_RESTART;
 *   - orphaned generation attempts end `failed` / `restart_interrupted`
 *     while terminal rows are untouched (rows API — the attempts surface is
 *     admin-only analytics, not a per-row read).
 */

import type { DB, } from "@/db/schema";
import { RESTART_INTERRUPTED_REASON, } from "@/generation/cancellation-tracker/restart-reconcile";
import { __resetVideoJobsForTests, } from "@/generation/video-jobs";
import { createLogger, } from "@/logger";
import { createBootReconcilers, runRestartRecovery, } from "@/server/restart-recovery";
import { INTERRUPTED_BY_RESTART, } from "@/services/job-journal";
import { insertGenerationAttempts, insertRequestResults, } from "@/test-utils/insert-helpers";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { type ApiClient, createClient, } from "../helpers/client";
import { SEED, seedChat, seedMessage, seedUsers, } from "../helpers/seed";
import { createTestServer, type TestServer, } from "../helpers/server";

/** Parked (resumable) journaled video job payload. */
function parkedRecord(id: string, ownerId: string,): Record<string, unknown> {
  return {
    id,
    ownerId,
    status: "pending",
    request: { prompt: "a cat", },
    providers: [],
    deadline: Date.now() + 60_000,
    createdAt: Date.now(),
    deferred: true,
    scheduledFor: Date.now() + 60_000,
  };
}

/** Stale mid-render journaled video job payload (no deferred marker). */
function runningRecord(id: string, ownerId: string,): Record<string, unknown> {
  return {
    id,
    ownerId,
    status: "pending",
    request: { prompt: "a dog", },
    providers: [],
    deadline: Date.now() + 60_000,
    createdAt: Date.now(),
  };
}

describe("Restart recovery E2E", () => {
  let server: TestServer;
  let api: ApiClient;
  let db: Kysely<DB>;

  beforeAll(async () => {
    server = await createTestServer();
    db = server.db;
    await seedUsers(db,);
    api = createClient(server.url,);
    await api.loginAs(SEED.user.username, SEED.user.password,);

    __resetVideoJobsForTests();

    // Request-result mirrors the video store keeps in sync (same shape the
    // submit route writes; the request-results sweep reads them).
    await insertRequestResults(db, "POST", "/api/v1/generation/video", "pending", "2026-11-27T11:00:00.000Z", {
      id: "e2e-rst-parked",
      user_id: SEED.user.id,
    },);

    await insertRequestResults(db, "POST", "/api/v1/generation/video", "pending", "2026-11-27T11:00:01.000Z", {
      id: "e2e-rst-running",
      user_id: SEED.user.id,
    },);

    for (
      const [id, payload,] of [
        ["e2e-rst-parked", parkedRecord("e2e-rst-parked", SEED.user.id,),],
        ["e2e-rst-running", runningRecord("e2e-rst-running", SEED.user.id,),],
      ] as const
    ) {
      await db.insertInto("background_jobs",).values({
        id,
        kind: "video",
        owner_id: SEED.user.id,
        owner_slug: null,
        status: "pending",
        payload: JSON.stringify(payload,),
        created_at: "2026-11-27T11:00:00.000Z",
        updated_at: "2026-11-27T11:00:00.000Z",
      },).execute();
    }

    // Chat + parent message row for the attempts' FK (user actor above).
    await seedChat(db,);
    await seedMessage(db,);

    // One orphaned in-flight attempt + one terminal attempt the sweep must
    // not touch (chat/actor rows reference the seeded user actor).
    await insertGenerationAttempts(
      db,
      SEED.chat.id,
      SEED.message.id,
      SEED.user.id,
      "rst-orphan",
      "mock-model",
      "mock-provider",
      {
        id: "e2e-rst-attempt-orphan",
        status: "processing",
      },
    );

    await insertGenerationAttempts(
      db,
      SEED.chat.id,
      SEED.message.id,
      SEED.user.id,
      "rst-done",
      "mock-model",
      "mock-provider",
      {
        id: "e2e-rst-attempt-done",
        status: "completed",
        completed_at: "2026-11-27T11:05:00.000Z",
      },
    );

    // The boot sweep start.ts runs before seeding/serving.
    await runRestartRecovery(
      { database: db, logger: createLogger({ level: "error", },), instanceSlug: null, },
      createBootReconcilers({ config: server.config, },),
    );
  },);

  afterAll(async () => {
    __resetVideoJobsForTests();
    await server.close();
  },);

  test("parked deferred job resumes: status endpoint reports pending/deferred", async () => {
    const res = await api.get<{ data: { jobId: string; status: string; deferred: boolean } }>(
      "/api/v1/generation/video/status/e2e-rst-parked",
    );

    expect(res.ok,).toBe(true,);
    expect(res.data!.data.jobId,).toBe("e2e-rst-parked",);
    expect(res.data!.data.status,).toBe("pending",);
    expect(res.data!.data.deferred,).toBe(true,);
  });

  test("stale in-flight job fails closed with the restart-interrupted reason", async () => {
    const res = await api.get<{ data: { jobId: string; status: string; error: string; code: number } }>(
      "/api/v1/generation/video/status/e2e-rst-running",
    );

    expect(res.ok,).toBe(true,);
    expect(res.data!.data.status,).toBe("failed",);
    expect(res.data!.data.error,).toBe(INTERRUPTED_BY_RESTART,);
    expect(res.data!.data.code,).toBe(500,);
  });

  test("sweeps keep the resumed row's journal + request row and fail the stale one", async () => {
    const left = await db.selectFrom("background_jobs",).selectAll()
      .where("id", "in", ["e2e-rst-parked", "e2e-rst-running",],).execute();

    // The resumed job releases its own row only when it finishes; the
    // interrupted row is deleted in the same pass (no live store to release).
    expect(left.map((row,) => row.id),).toEqual(["e2e-rst-parked",],);

    const parkedRequest = await db.selectFrom("request_results",).selectAll()
      .where("id", "=", "e2e-rst-parked",).executeTakeFirstOrThrow();

    expect(parkedRequest.status,).toBe("pending",);

    const runningRequest = await db.selectFrom("request_results",).selectAll()
      .where("id", "=", "e2e-rst-running",).executeTakeFirstOrThrow();

    expect(runningRequest.status,).toBe("failed",);
  });

  test("orphaned generation attempt is failed closed; terminal row untouched", async () => {
    const orphan = await db.selectFrom("generation_attempts",).selectAll()
      .where("id", "=", "e2e-rst-attempt-orphan",).executeTakeFirstOrThrow();

    expect(orphan.status,).toBe("failed",);
    expect(orphan.error_message,).toBe(RESTART_INTERRUPTED_REASON,);
    expect(orphan.completed_at,).not.toBeNull();

    const done = await db.selectFrom("generation_attempts",).selectAll()
      .where("id", "=", "e2e-rst-attempt-done",).executeTakeFirstOrThrow();

    expect(done.status,).toBe("completed",);
    expect(done.error_message,).toBeNull();
  });
});
