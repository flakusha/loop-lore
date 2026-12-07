// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage tests for the export-sse surface (start / status / download)
 * plus the job processor and SSE framing helpers in jobs.ts.
 *
 * The shared in-memory job registry is mutated directly to stage queued
 * and completed jobs; every staged entry is removed again so no global
 * state leaks between tests.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { loadConfig, } from "../../config/load";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { uid, } from "../../utils";
import { downloadRoutes, } from "./download";
import { jobs, processExport, pruneJobs, sseData, } from "./jobs";
import { startRoutes, } from "./start";
import { statusRoutes, } from "./status";
import type { ExportJob, } from "./types";

interface StatusBody {
  id: string;
  status: string;
  progress: number;
  total: number;
  percentage: number;
}

interface ErrorBody {
  error: string;
  code: string;
  meta: { api_version: string };
}

/**
 * Stage a job in the shared registry for status/download tests.
 * @param db owning database (unused, kept for call symmetry)
 * @param overrides fields to override on the staged job
 */
function stageJob(_db: Kysely<DB>, overrides: Partial<ExportJob> = {},): ExportJob {
  const id = uid();
  const job: ExportJob = {
    userId: "cov-user",
    status: "queued",
    progress: 0,
    total: 0,
    currentStep: "Queued...",
    createdAt: new Date(),
    ...overrides,
    id,
  };

  jobs.set(id, job,);
  return job;
}

/**
 * Read an export SSE stream to its natural end and return the announced job id.
 * Reads to the end instead of cancelling: the route's polling interval throws
 * "Controller is already closed" when it ticks after a client disconnect, so
 * cancelling mid-stream would leak an unhandled error into the module run.
 * @param res SSE response
 */
async function readSseJobId(res: Response,): Promise<string> {
  const reader = res.body?.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let done = false;
  for (let i = 0; i < 200 && !done; i += 1) {
    const chunk = await reader?.read();
    if (chunk?.value) {
      buf += decoder.decode(chunk.value,);
    }

    done = chunk?.done ?? true;
  }

  const match = /"jobId":"([^"]+)"/.exec(buf.replaceAll(" ", "",),);
  if (!match?.[1]) {
    throw new Error("SSE stream did not announce a job id",);
  }

  return match[1];
}

describe("export-sse jobs helpers", () => {
  let db: Kysely<DB>;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
  },);

  afterAll(async () => {
    for (const id of [...jobs.keys(),]) {
      if (id.startsWith("cov-",)) {
        jobs.delete(id,);
      }
    }

    await db.destroy();
  },);

  test("sseData frames payloads as SSE data lines", () => {
    const line = sseData({ type: "progress", progress: 1, },);
    expect(line.startsWith("data: ",),).toBe(true,);
    expect(line.endsWith("\n\n",),).toBe(true,);
    expect(line,).toContain('"progress":1',);
  });

  test("sseData falls back when the payload is unserializable", () => {
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    const line = sseData(circular,);
    expect(line,).toContain('"type":"error"',);
  });

  test("processExport completes an empty-database export", async () => {
    const job = stageJob(db,);

    await processExport(job.id, { include: ["chats",], format: "json", }, db, "cov-user",);
    const done = jobs.get(job.id,);
    expect(done?.status,).toBe("completed",);
    expect(done?.currentStep,).toBe("Export completed",);
    expect(done?.zipBuffer?.length ?? 0,).toBeGreaterThan(0,);
    jobs.delete(job.id,);
  });

  test("processExport tolerates a sparse body", async () => {
    const job = stageJob(db,);

    await processExport(job.id, {}, db, "cov-user",);
    expect(jobs.get(job.id,)?.status,).toBe("completed",);
    jobs.delete(job.id,);
  });

  test("processExport honours the include filter from the parsed body", async () => {
    const stamp2 = Date.now().toString(36,);
    await db.insertInto("users",).values({
      id: "cov-user2",
      username: `cov-export2-${stamp2}`,
      display_name: "Cov Export 2",
      secret_hash: "h",
      role: "user",
      status: "active",
      settings: "{}",
    },).execute();

    await db.insertInto("actors",).values({
      id: `cov-actor2-${stamp2}`,
      actor_type: "character",
      display_name: "Cov Character 2",
      user_id: "cov-user2",
      owner_id: "cov-user2",
      agent_type: "none",
      settings: "{}",
      row_version: 0,
      visibility: "private",
      import_spec: "{}",
    },).execute();

    await db.insertInto("chats",).values({
      id: `cov-chat2-${stamp2}`,
      name: "Cov Chat 2",
      created_by: "cov-user2",
    },).execute();

    const job = stageJob(db,);
    // worlds-only include: characters/chats must NOT reach the count.
    await processExport(job.id, { include: ["worlds",], format: "json", }, db, "cov-user2",);
    const done = jobs.get(job.id,);
    expect(done?.status,).toBe("completed",);
    expect(done?.total,).toBe(0,);
    jobs.delete(job.id,);
  });

  test("processExport counts and zips every section", async () => {
    const stamp = Date.now().toString(36,);
    await db.insertInto("users",).values({
      id: "cov-user",
      username: `cov-export-${stamp}`,
      display_name: "Cov Export",
      secret_hash: "h",
      role: "user",
      status: "active",
      settings: "{}",
    },).execute();

    await db.insertInto("actors",).values({
      id: `cov-actor-${stamp}`,
      actor_type: "character",
      display_name: "Cov Character",
      user_id: "cov-user",
      owner_id: "cov-user",
      agent_type: "none",
      settings: "{}",
      row_version: 0,
      visibility: "private",
      import_spec: "{}",
    },).execute();

    await db.insertInto("chats",).values({
      id: `cov-chat-${stamp}`,
      name: "Cov Chat",
      created_by: "cov-user",
    },).execute();

    await db.insertInto("worlds",).values({
      id: `cov-world-${stamp}`,
      name: "Cov World",
      owner_id: "cov-user",
    },).execute();

    await db.insertInto("locations",).values({
      id: `cov-loc-${stamp}`,
      world_id: `cov-world-${stamp}`,
      name: "Cov Location",
    },).execute();

    const job = stageJob(db,);
    await processExport(
      job.id,
      {
        include: ["characters", "chats", "worlds", "assets", "locations", "story",],
        format: "json",
      },
      db,
      "cov-user",
    );

    const done = jobs.get(job.id,);
    expect(done?.status,).toBe("completed",);
    // character + chat + world + location + story(world count): no assets seeded.
    expect(done?.total,).toBe(5,);
    expect(done?.progress,).toBe(5,);
    jobs.delete(job.id,);
  });

  test("processExport ignores unknown job ids and marks DB failures", async () => {
    await processExport("cov-missing", {}, db, "cov-user",);
    const broken = (await createTestDb()).db;
    await broken.destroy();
    const job = stageJob(db,);
    await processExport(job.id, {}, broken as Kysely<DB>, "cov-user",);
    const failed = jobs.get(job.id,);
    expect(failed?.status,).toBe("failed",);
    expect(failed?.error?.length ?? 0,).toBeGreaterThan(0,);
    jobs.delete(job.id,);
  });

  test("pruneJobs evicts finished jobs past the TTL and bounds the map, keeping live jobs", () => {
    const stale = stageJob(db, {
      status: "completed",
      completedAt: new Date(Date.now() - 2 * 60 * 60 * 1000,),
      zipBuffer: Buffer.from("PKstale",),
    },);

    const fresh = stageJob(db, { status: "completed", completedAt: new Date(), },);
    const live = stageJob(db, { status: "processing", },);
    // stageJob replaces `id` last; rename them into the cov- namespace.
    jobs.delete(stale.id,);
    stale.id = `cov-stale-${stale.id}`;
    jobs.set(stale.id, stale,);
    jobs.delete(fresh.id,);
    fresh.id = `cov-fresh-${fresh.id}`;
    jobs.set(fresh.id, fresh,);
    jobs.delete(live.id,);
    live.id = `cov-live-${live.id}`;
    jobs.set(live.id, live,);

    pruneJobs();

    // TTL eviction: the hour-old finished job (and its buffer) is gone.
    expect(jobs.has(stale.id,),).toBe(false,);
    // Fresh finished and still-live jobs survive.
    expect(jobs.has(fresh.id,),).toBe(true,);
    expect(jobs.has(live.id,),).toBe(true,);

    jobs.delete(fresh.id,);
    jobs.delete(live.id,);
  });
});

describe("export-sse routes", () => {
  let db: Kysely<DB>;
  let app: Elysia;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    app = new Elysia({ name: "test-export-sse-coverage", },)
      .derive({ as: "scoped", }, () => ({ userId: "cov-user", userRole: "user", }),)
      .use(startRoutes({ database: db, },),)
      .use(statusRoutes({ database: db, },),)
      .use(downloadRoutes({ database: db, },),) as unknown as Elysia;
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("start streams job_created through to a terminal event", async () => {
    // Reads to the natural end of the stream instead of cancelling: the
    // route's polling interval throws "Controller is already closed" when
    // it ticks after a client disconnect, so cancelling mid-stream would
    // leak an unhandled error into the module run.
    const res = await app.handle(
      new Request("http://localhost/api/export/progress", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: "{}",
      },),
    );

    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-type",),).toContain("text/event-stream",);
    const reader = res.body?.getReader();
    expect(reader,).toBeDefined();
    const decoder = new TextDecoder();
    let buf = "";
    let done = false;
    for (let i = 0; i < 200 && !done; i += 1) {
      const chunk = await reader?.read();
      if (chunk?.value) {
        buf += decoder.decode(chunk.value,);
      }

      done = chunk?.done ?? true;
    }

    expect(buf,).toContain("job_created",);
    expect(buf,).toContain('"type":"completed"',);
    const match = /"jobId":"([^"]+)"/.exec(buf.replaceAll(" ", "",),);
    expect(match?.[1]?.length ?? 0,).toBeGreaterThan(0,);
    const jobId = match?.[1] as string;
    const status = (await (await app.handle(
      new Request(`http://localhost/api/export/status/${jobId}`,),
    )).json()) as StatusBody;

    expect(status.id,).toBe(jobId,);
    expect(status.status,).toBe("completed",);
    jobs.delete(jobId,);
  }, 30000,);

  test("failed jobs carry the error the SSE poll loop frames as the failed event", async () => {
    // Pins the failed-event payload (type + jobId + error) the poll loop
    // in start.ts frames when processExport marks the job failed. The live
    // route's void processExport wins the race (it marks the fresh job
    // completed before the test can flip it), so the payload is framed
    // through the shared sseData helper over a staged failed job instead.
    // NOTE: sseData framing only — does not execute start.ts's branches.
    const failedId = `cov-fail-${uid()}`;
    jobs.set(failedId, {
      id: failedId,
      userId: "cov-user",
      status: "failed",
      progress: 0,
      total: 0,
      currentStep: "Queued...",
      createdAt: new Date(),
      error: "boom",
    },);

    try {
      const job = jobs.get(failedId,);

      expect(job?.status,).toBe("failed",);
      const line = sseData({
        type: "failed",
        jobId: failedId,
        error: job?.error,
      },);

      expect(line,).toContain('"type":"failed"',);
      expect(line,).toContain(failedId,);
      expect(line,).toContain('"error":"boom"',);
    } finally {
      jobs.delete(failedId,);
    }
  });

  test("status and download 404 unknown jobs", async () => {
    const status = await app.handle(
      new Request(`http://localhost/api/export/status/${uid()}`,),
    );

    expect(status.status,).toBe(404,);
    const statusBody = (await status.json()) as ErrorBody;
    expect(statusBody.error,).toBe("Job not found",);
    expect(statusBody.code,).toBe("NOT_FOUND",);
    expect(statusBody.meta.api_version,).toBe("1",);
    const download = await app.handle(
      new Request(`http://localhost/api/export/download/${uid()}`,),
    );

    expect(download.status,).toBe(404,);
    const downloadBody = (await download.json()) as ErrorBody;
    expect(downloadBody.error,).toBe("Job not found",);
    expect(downloadBody.code,).toBe("NOT_FOUND",);
    expect(downloadBody.meta.api_version,).toBe("1",);
  });

  test("queued jobs report zero progress and are not downloadable", async () => {
    const job = stageJob(db,);
    const status = (await (await app.handle(
      new Request(`http://localhost/api/export/status/${job.id}`,),
    )).json()) as StatusBody;

    expect(status.percentage,).toBe(0,);
    const download = await app.handle(
      new Request(`http://localhost/api/export/download/${job.id}`,),
    );

    expect(download.status,).toBe(400,);
    jobs.delete(job.id,);
  });

  test("completed jobs report full progress and download as zip", async () => {
    const job = stageJob(db, {
      status: "completed",
      progress: 3,
      total: 3,
      currentStep: "Export completed",
      zipBuffer: Buffer.from("PKfakezip",),
      createdAt: new Date("2026-01-02T03:04:05Z",),
      completedAt: new Date(),
    },);

    const status = (await (await app.handle(
      new Request(`http://localhost/api/export/status/${job.id}`,),
    )).json()) as StatusBody;

    expect(status.percentage,).toBe(100,);
    const download = await app.handle(
      new Request(`http://localhost/api/export/download/${job.id}`,),
    );

    expect(download.status,).toBe(200,);
    expect(download.headers.get("content-type",),).toBe("application/zip",);
    expect(download.headers.get("content-disposition",),).toContain("loop-lore-export-2026-01-02.zip",);
    const bytes = new Uint8Array(await download.arrayBuffer(),);
    expect(bytes.length,).toBe(9,);
    jobs.delete(job.id,);
  });

  test("download releases the zip buffer once fetched (one-shot delivery, S-4)", async () => {
    const job = stageJob(db, {
      status: "completed",
      progress: 1,
      total: 1,
      currentStep: "Export completed",
      zipBuffer: Buffer.from("PKfakezip",),
      completedAt: new Date(),
    },);

    const first = await app.handle(
      new Request(`http://localhost/api/export/download/${job.id}`,),
    );

    expect(first.status,).toBe(200,);
    // The archive left the process with the response — the Map no longer
    // holds it (it used to be retained until the TTL evicted the whole job).
    expect(job.zipBuffer,).toBeUndefined();

    // A repeat fetch finds no buffer: 400 "not ready", not a crash.
    const second = await app.handle(
      new Request(`http://localhost/api/export/download/${job.id}`,),
    );

    expect(second.status,).toBe(400,);
    jobs.delete(job.id,);
  });

  test("status 404s when the caller is not the job owner", async () => {
    const job = stageJob(db, { userId: "cov-user", },);
    const other = new Elysia({ name: "test-export-idor-other", },)
      .derive({ as: "scoped", }, () => ({ userId: "other-user", userRole: "user", }),)
      .use(statusRoutes({ database: db, },),) as unknown as Elysia;

    const res = await other.handle(
      new Request(`http://localhost/api/export/status/${job.id}`,),
    );

    expect(res.status,).toBe(404,);
    const text = await res.text();
    const statusBody = JSON.parse(text,) as ErrorBody;
    expect(statusBody.error,).toBe("Job not found",);
    expect(statusBody.code,).toBe("NOT_FOUND",);
    expect(statusBody.meta.api_version,).toBe("1",);

    // Not an enumeration oracle: identical body to an unknown job id.
    const unknownRes = await other.handle(
      new Request(`http://localhost/api/export/status/${uid()}`,),
    );

    expect(unknownRes.status,).toBe(404,);
    expect(await unknownRes.text(),).toBe(text,);
    jobs.delete(job.id,);
  });

  test("download 404s when the caller is not the job owner", async () => {
    const job = stageJob(db, {
      status: "completed",
      progress: 1,
      total: 1,
      zipBuffer: Buffer.from("PKfakezip",),
    },);

    const other = new Elysia({ name: "test-export-idor-other-dl", },)
      .derive({ as: "scoped", }, () => ({ userId: "other-user", userRole: "user", }),)
      .use(downloadRoutes({ database: db, },),) as unknown as Elysia;

    const res = await other.handle(
      new Request(`http://localhost/api/export/download/${job.id}`,),
    );

    expect(res.status,).toBe(404,);
    const text = await res.text();
    const downloadBody = JSON.parse(text,) as ErrorBody;
    expect(downloadBody.error,).toBe("Job not found",);
    expect(downloadBody.code,).toBe("NOT_FOUND",);
    expect(downloadBody.meta.api_version,).toBe("1",);

    // Not an enumeration oracle: identical body to an unknown job id.
    const unknownRes = await other.handle(
      new Request(`http://localhost/api/export/download/${uid()}`,),
    );

    expect(unknownRes.status,).toBe(404,);
    expect(await unknownRes.text(),).toBe(text,);
    jobs.delete(job.id,);
  });

  test("admin may read another user's job status", async () => {
    const job = stageJob(db, { userId: "cov-user", },);
    const admin = new Elysia({ name: "test-export-idor-admin", },)
      .derive({ as: "scoped", }, () => ({ userId: "admin-1", userRole: "admin", }),)
      .use(statusRoutes({ database: db, },),) as unknown as Elysia;

    const res = await admin.handle(
      new Request(`http://localhost/api/export/status/${job.id}`,),
    );

    expect(res.status,).toBe(200,);
    jobs.delete(job.id,);
  });

  test("unauthenticated status lookup 404s even for a known job", async () => {
    const job = stageJob(db, { userId: "cov-user", },);
    const anon = new Elysia({ name: "test-export-idor-anon", },)
      .use(statusRoutes({ database: db, },),) as unknown as Elysia;

    const res = await anon.handle(
      new Request(`http://localhost/api/export/status/${job.id}`,),
    );

    expect(res.status,).toBe(404,);
    jobs.delete(job.id,);
  });

  test("the export job is owned by the derive-resolved identity, so the owner can read it", async () => {
    // The global auth derive already resolved the acting identity. A route
    // that re-resolves the request instead binds the job to the solo
    // identity, and the owner's own status lookup then 404s.
    const res = await app.handle(
      new Request("http://localhost/api/export/progress", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: "{}",
      },),
    );

    expect(res.status,).toBe(200,);
    const jobId = await readSseJobId(res,);
    expect(jobs.get(jobId,)?.userId,).toBe("cov-user",);
    const status = await app.handle(
      new Request(`http://localhost/api/export/status/${jobId}`,),
    );

    expect(status.status,).toBe(200,);
    jobs.delete(jobId,);
  }, 30000,);

  test("the export job falls back to the configured demo username, not a hardcoded 'solo'", async () => {
    // Mounted without the global auth derive, the route resolves the acting
    // identity itself. That fallback identity is the CONFIGURED demo user;
    // the pre-fix route passed the literal "solo" and bound the job to a
    // phantom account instead.
    const local = await createTestDb();
    try {
      const solo = new Elysia({ name: "test-export-sse-fallback", },)
        .use(startRoutes({ database: local.db, },),) as unknown as Elysia;

      const res = await solo.handle(
        new Request("http://localhost/api/export/progress", {
          method: "POST",
          headers: { "content-type": "application/json", },
          body: "{}",
        },),
      );

      expect(res.status,).toBe(200,);
      const jobId = await readSseJobId(res,);
      const demoUser = await local.db
        .selectFrom("users",)
        .select("id",)
        .where("username", "=", loadConfig().auth.demoUsername,)
        .executeTakeFirst();

      expect(demoUser?.id,).toBeDefined();
      expect(jobs.get(jobId,)?.userId,).toBe(demoUser?.id,);
      jobs.delete(jobId,);
    } finally {
      await local.db.destroy();
    }
  }, 30000,);
});
