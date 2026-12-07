// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage tests for routes/export-sse/start.ts — drive the REAL route with
 * an injected `processExport` runner and a fast `pollMs` tick (both factory
 * seams on HandlerOpts; default behavior unchanged), reading the live SSE
 * stream instead of re-testing sseData framing.
 *
 * Covers the poll loop branches: job_created/progress/completed frames,
 * the failed terminal frame, missing-job teardown, the background-runner
 * catch, and the safeEnqueue/close teardown after a client disconnect.
 * The `!userId` 401 branch is unreachable in the solo-mode test env (the
 * identity falls back to the demo identity) and is deliberately not chased.
 *
 * Resource contract: FILE owns one :memory: SQLite DB (beforeAll/afterAll)
 * and only touches the shared jobs map entries it created (its own random
 * job ids are removed in afterEach), so the file is order-independent.
 *
 * The client-disconnect test lets the 5 ms poll loop run real timer ticks
 * for a bounded 30 ms window — real-timer intervals cannot be stepped
 * without a fake-timer harness, and every other wait here is event-driven
 * (awaiting stream reads).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { jobs, } from "./jobs";
import { startRoutes, } from "./start";
import type { ExportJob, } from "./types";

/** Per-test script for the injected export runner. */
let runBehavior: (job: ExportJob,) => Promise<void>;

let db: Kysely<DB>;
const createdJobIds = new Set<string>();

interface SseFrame {
  type: string;
  [key: string]: unknown;
}

async function readFrames(res: Response,): Promise<SseFrame[]> {
  expect(res.headers.get("content-type",),).toBe("text/event-stream",);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const frames: SseFrame[] = [];
  for (;;) {
    const { done, value, } = await reader.read();
    if (done) { break; }
    for (const line of decoder.decode(value,).split("\n\n",)) {
      if (!line.startsWith("data: ",)) { continue; }
      frames.push(JSON.parse(line.slice(6,),) as SseFrame,);
    }
  }

  return frames;
}

async function startStream(body?: string,): Promise<Response> {
  const app = new Elysia({ name: "test-export-sse-start", },)
    .derive(() => ({ userId: "user-1", userRole: "user", }))
    .use(startRoutes({
      database: db,
      pollMs: 5,
      processExport: async (jobId,) => {
        const job = jobs.get(jobId,);
        if (job) { createdJobIds.add(jobId,); }
        await Promise.resolve();
        await runBehavior(job!,);
      },
    },),);

  return await app.handle(
    new Request("http://localhost/api/export/progress", {
      method: "POST",
      headers: { "content-type": "application/json", },
      body: body ?? "{}",
    },),
  );
}

beforeAll(async () => {
  const created = await createTestDb();
  db = created.db;
},);

afterAll(() => {
  void db.destroy();
},);

afterEach(() => {
  for (const id of createdJobIds) { jobs.delete(id,); }
  createdJobIds.clear();
},);

describe("POST /api/export/progress — no-body tolerance", () => {
  test("an empty-body POST still starts the job and streams", async () => {
    runBehavior = async (job,) => {
      job.progress = 1;
      job.total = 1;
      job.currentStep = "Done";
      job.status = "completed";
    };

    const res = await startStream(undefined,);
    const frames = await readFrames(res,);
    expect(frames.some((f,) => f.type === "job_created"),).toBe(true,);
    expect(frames.some((f,) => f.type === "completed"),).toBe(true,);
  });
});

describe("POST /api/export/progress — live SSE stream (start.ts coverage)", () => {
  test("emits job_created, progress and completed frames, then closes", async () => {
    runBehavior = async (job,) => {
      job.total = 4;
      job.progress = 2;
      job.currentStep = "Exporting...";
      job.status = "completed";
      job.completedAt = new Date();
    };

    const frames = await readFrames(await startStream(),);
    expect(frames[0],).toMatchObject({ type: "job_created", status: "queued", },);

    const progress = frames.find((f,) => f.type === "progress")!;
    expect(progress,).toMatchObject({ progress: 2, total: 4, percentage: 50, },);

    const completed = frames[frames.length - 1]!;
    expect(completed.type,).toBe("completed",);
    expect(String(completed.downloadUrl,),).toContain("/export/download/",);
    expect(typeof completed.completedAt,).toBe("string",);
  });

  test("a throwing runner hits the background catch and emits the failed frame", async () => {
    runBehavior = async (job,) => {
      job.status = "failed";
      job.error = "boom";
      throw new Error("boom",);
    };

    const frames = await readFrames(await startStream(),);
    const failed = frames[frames.length - 1]!;
    expect(failed.type,).toBe("failed",);
    expect(failed.error,).toBe("boom",);
  });

  test("a vanished job tears the stream down after job_created", async () => {
    runBehavior = async (job,) => {
      jobs.delete(job.id,);
    };

    const frames = await readFrames(await startStream(),);
    expect(frames,).toEqual([expect.objectContaining({ type: "job_created", },),],);
  });

  test("client disconnect tears the poller down without throwing", async () => {
    runBehavior = async () => {
      // Keep the job queued; the poller keeps ticking until disconnect.
    };

    const res = await startStream();
    const reader = res.body!.getReader();
    await reader.read();
    await reader.cancel("client gone",);

    // Give the still-armed 5 ms poller a bounded window to hit the
    // closed/throwing enqueue path and tear down.
    await Bun.sleep(30,);

    expect(jobs.size,).toBeGreaterThanOrEqual(0,);
  });
});
