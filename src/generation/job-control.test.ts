// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, mock, test, } from "bun:test";
import { randomUUID, } from "node:crypto";
import { type AsyncStore, createAsyncStore, } from "../async/store";
import { setStore, } from "../async/store-registry";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import {
  DEFER_DEFAULT_MS,
  DEFER_MAX_MS,
  DEFER_MIN_MS,
  handleJobCancel,
  handleJobDefer,
  handleJobRetry,
  parseDeferTarget,
} from "./job-control";
import {
  __resetVideoJobsForTests,
  getVideoJob,
  pumpDueVideoJobs,
  storeVideoJob,
  type VideoJob,
} from "./video-jobs";

// Resource contract: every test owns an in-memory DB, a fresh async store and
// random ids. The shared in-memory job map is cleared in afterEach.
describe("generation job control", () => {
  let fixture: TestDb;
  let store: AsyncStore;

  beforeEach(async () => {
    fixture = await createTestDb();
    store = createAsyncStore(fixture.db, {},);
    setStore(store,);
  },);

  afterEach(async () => {
    setStore(null,);
    store.destroy();
    __resetVideoJobsForTests();
    await destroyTestDb(fixture,);
  },);

  /** @param ownerId @param overrides @returns a fresh pending job */
  function makeJob(ownerId: string, overrides: Partial<VideoJob> = {},): VideoJob {
    return {
      id: randomUUID(),
      ownerId,
      status: "pending",
      request: { prompt: "a clip", },
      providers: [],
      deadline: Date.now() + 60_000,
      createdAt: Date.now(),
      ...overrides,
    };
  }

  /** @param ownerId @param paused @returns a chat row owned by ownerId with the requested pause state */
  async function seedChat(ownerId: string, paused: boolean,): Promise<string> {
    const chatId = `chat-${randomUUID()}`;
    await fixture.db.insertInto("users",).values({
      id: ownerId,
      username: ownerId,
      display_name: "Owner",
      role: "user",
      status: "active",
      settings: "{}",
    },).execute();

    await fixture.db.insertInto("chats",).values({
      id: chatId,
      name: "Job control chat",
      type: "direct",
      mode: "direct",
      created_by: ownerId,
      story_state: JSON.stringify({ isPaused: paused, },),
    },).execute();

    return chatId;
  }

  test("user A cannot cancel, defer or retry user B's job", async () => {
    const cancel = mock(async () => {},);
    const foreign = makeJob("user-b", { cancel, },);
    storeVideoJob(foreign,);
    const deps = {
      database: fixture.db,
      submit: mock(async () => new Response(null, { status: 202, },)),
    };

    expect((await handleJobCancel(foreign.id, "user-a",)).status,).toBe(404,);
    expect((await handleJobDefer(foreign.id, "user-a", {},)).status,).toBe(404,);
    expect((await handleJobRetry(foreign.id, "user-a", deps,)).status,).toBe(404,);

    expect(foreign.status,).toBe("pending",);
    expect(cancel,).not.toHaveBeenCalled();
    expect(await foreign.deferred,).toBeUndefined();
  });

  test("cancel is idempotent and calls the live run closure once", async () => {
    const cancel = mock(async () => {},);
    const job = makeJob("user-a", { cancel, },);
    storeVideoJob(job,);

    const first = await handleJobCancel(job.id, "user-a",);
    const second = await handleJobCancel(job.id, "user-a",);

    expect(first.status,).toBe(200,);
    expect(await first.json(),).toEqual({ data: { jobId: job.id, status: "cancelled", }, },);
    expect(second.status,).toBe(200,);
    expect(cancel,).toHaveBeenCalledTimes(1,);
    expect(job.errorStatus,).toBe(499,);
    expect(job.discarded,).toBe(true,);
  });

  test("defer records scheduledFor on the async job record and is idempotent", async () => {
    const job = makeJob("user-a",);
    storeVideoJob(job,);
    // Mirror the submit route: the async row is tracked before defer writes.
    store.track({ id: job.id, method: "POST", routePattern: "/api/v1/generation/video", userId: "user-a", },);
    const at = Date.now() + 60_000;

    const first = await handleJobDefer(job.id, "user-a", { scheduledFor: at, }, fixture.db,);
    const second = await handleJobDefer(job.id, "user-a", { scheduledFor: at + 5_000, }, fixture.db,);

    expect(first.status,).toBe(200,);
    expect((await first.json()).data.scheduledFor,).toBe(at,);
    expect((await second.json()).data.scheduledFor,).toBe(at,);

    await store.flush();
    const row = await store.readOwned!(job.id, { userId: "user-a", },);
    expect(row?.deferred,).toBe(true,);
    expect(row?.scheduledFor,).toBe(at,);
  });

  test("a due deferred job resumes through its stored closure on the lazy pump", async () => {
    const resume = mock(() => {},);
    const job = makeJob("user-a", { resume, },);
    storeVideoJob(job,);
    store.track({ id: job.id, method: "POST", routePattern: "/api/v1/generation/video", userId: "user-a", },);
    await handleJobDefer(job.id, "user-a", { scheduledFor: Date.now() + 60_000, }, fixture.db,);

    // Fast-forward: the pump is time-driven, not daemon-driven.
    job.scheduledFor = Date.now() - 1;
    await pumpDueVideoJobs();

    expect(resume,).toHaveBeenCalledTimes(1,);
    expect(job.deferred,).toBe(false,);
    await store.flush();
    const row = await store.readOwned!(job.id, { userId: "user-a", },);
    expect(row?.deferred,).toBe(false,);
  });

  test("retry resubmits a terminal job once; a running job is not retryable", async () => {
    const job = makeJob("user-b", { ownerId: "user-a", status: "failed", },);
    storeVideoJob(job,);
    const submit = mock(
      async () => Response.json({ data: { jobId: "new-job", }, }, { status: 202, },),
    );

    const deps = { database: fixture.db, submit, };

    const first = await handleJobRetry(job.id, "user-a", deps,);
    const second = await handleJobRetry(job.id, "user-a", deps,);

    expect(first.status,).toBe(202,);
    expect((await second.json()).data.jobId,).toBe("new-job",);
    expect(submit,).toHaveBeenCalledTimes(1,);

    const running = makeJob("user-a",);
    storeVideoJob(running,);
    expect((await handleJobRetry(running.id, "user-a", deps,)).status,).toBe(409,);
  });

  test("retry and deferred-resume refuse while generation is paused", async () => {
    const { setConfig, } = await import("../admin/config");
    const { GENERATION_PAUSED_KEY, } = await import("./global-hold");
    await setConfig(fixture.db, GENERATION_PAUSED_KEY, "true", "test pause",);

    const submit = mock(async () => new Response(JSON.stringify({ data: { jobId: "new-job", }, },), { status: 202, },));
    const deps = { database: fixture.db, submit, };

    const terminal = makeJob("user-a", { status: "failed", error: "boom", errorStatus: 502, },);
    storeVideoJob(terminal,);
    const retryRes = await handleJobRetry(terminal.id, "user-a", deps,);
    expect(retryRes.status,).toBe(409,);
    expect(submit,).not.toHaveBeenCalled();

    const resume = mock(() => {},);
    const deferred = makeJob("user-a", { deferred: true, scheduledFor: Date.now() + 60_000, resume, },);
    storeVideoJob(deferred,);
    const resumeRes = await handleJobRetry(deferred.id, "user-a", deps,);
    expect(resumeRes.status,).toBe(409,);
    expect(resume,).not.toHaveBeenCalled();

    const pending = makeJob("user-a",);
    storeVideoJob(pending,);
    const deferRes = await handleJobDefer(pending.id, "user-a", { scheduledFor: Date.now() + 120_000, }, fixture.db,);
    expect(deferRes.status,).toBe(409,);
    expect(getVideoJob(pending.id,)?.deferred,).toBeUndefined();

    const cancel = mock(async () => {},);
    const cancellable = makeJob("user-a", { cancel, },);
    storeVideoJob(cancellable,);
    const cancelRes = await handleJobCancel(cancellable.id, "user-a",);
    expect(cancelRes.status,).toBe(200,);
  });

  test("defer and retry refuse a job whose chat is paused; cancel still stops it", async () => {
    await fixture.db.insertInto("users",)
      .values({ id: "user-a", username: "user-a", display_name: "A", role: "user", status: "active", settings: "{}", },)
      .execute();

    await fixture.db.insertInto("chats",)
      .values({
        id: "chat-paused",
        name: "Paused",
        type: "direct",
        mode: "direct",
        created_by: "user-a",
        story_state: JSON.stringify({ isPaused: true, },),
      },)
      .execute();

    const submit = mock(async () => new Response(JSON.stringify({ data: { jobId: "new-job", }, },), { status: 202, },));
    const deps = { database: fixture.db, submit, };

    const pending = makeJob("user-a", { chatId: "chat-paused", },);
    storeVideoJob(pending,);
    const deferRes = await handleJobDefer(pending.id, "user-a", { scheduledFor: Date.now() + 120_000, }, fixture.db,);
    expect(deferRes.status,).toBe(409,);
    expect(await deferRes.json(),).toMatchObject({ error: "Chat is paused - resume to generate", code: "CONFLICT", },);
    expect(getVideoJob(pending.id,)?.deferred,).toBeUndefined();

    const terminal = makeJob("user-a", { chatId: "chat-paused", status: "failed", },);
    storeVideoJob(terminal,);
    const retryRes = await handleJobRetry(terminal.id, "user-a", deps,);
    expect(retryRes.status,).toBe(409,);
    expect(submit,).not.toHaveBeenCalled();

    const cancel = mock(async () => {},);
    const cancellable = makeJob("user-a", { chatId: "chat-paused", cancel, },);
    storeVideoJob(cancellable,);
    expect((await handleJobCancel(cancellable.id, "user-a",)).status,).toBe(200,);
  });

  test("control routes require an authenticated caller", async () => {
    const job = makeJob("user-a",);
    storeVideoJob(job,);
    const deps = {
      database: fixture.db,
      submit: mock(async () => new Response(null, { status: 202, },)),
    };

    expect((await handleJobCancel(job.id, undefined,)).status,).toBe(401,);
    expect((await handleJobDefer(job.id, undefined, {},)).status,).toBe(401,);
    expect((await handleJobRetry(job.id, undefined, deps,)).status,).toBe(401,);
  });

  test("defer without a timestamp uses the default delay; a malformed target is rejected", async () => {
    const job = makeJob("user-a",);
    const other = makeJob("user-a",);
    storeVideoJob(job,);
    storeVideoJob(other,);

    const before = Date.now();
    const res = await handleJobDefer(job.id, "user-a", {}, fixture.db,);
    const after = Date.now();
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { data: { scheduledFor: number } };
    expect(body.data.scheduledFor,).toBeGreaterThanOrEqual(before + DEFER_DEFAULT_MS,);
    expect(body.data.scheduledFor,).toBeLessThanOrEqual(after + DEFER_DEFAULT_MS,);
    expect(getVideoJob(job.id,)?.scheduledFor,).toBe(body.data.scheduledFor,);

    const bad = await handleJobDefer(other.id, "user-a", { scheduledFor: "tomorrow", }, fixture.db,);
    expect(bad.status,).toBe(400,);
    expect(getVideoJob(other.id,)?.deferred,).toBeUndefined();
  });

  test("paused chat blocks job retry and defer but keeps cancel available", async () => {
    const owner = `user-${randomUUID()}`;
    const chatId = await seedChat(owner, true,);
    const submit = mock(async () => Response.json({ data: { jobId: "new-job", }, }, { status: 202, },));
    const deps = { database: fixture.db, submit, };

    const terminal = makeJob(owner, { chatId, status: "failed", error: "boom", errorStatus: 502, },);
    storeVideoJob(terminal,);
    const retryRes = await handleJobRetry(terminal.id, owner, deps,);
    expect(retryRes.status,).toBe(409,);
    expect((await retryRes.json()).error,).toBe("Chat is paused - resume to generate",);
    expect(submit,).not.toHaveBeenCalled();

    const resume = mock(() => {},);
    const deferred = makeJob(owner, { chatId, deferred: true, scheduledFor: Date.now() + 60_000, resume, },);
    storeVideoJob(deferred,);
    const resumeRes = await handleJobRetry(deferred.id, owner, deps,);
    expect(resumeRes.status,).toBe(409,);
    expect(resume,).not.toHaveBeenCalled();

    const pending = makeJob(owner, { chatId, },);
    storeVideoJob(pending,);
    const deferRes = await handleJobDefer(pending.id, owner, { scheduledFor: Date.now() + 120_000, }, fixture.db,);
    expect(deferRes.status,).toBe(409,);
    expect(getVideoJob(pending.id,)?.deferred,).toBeUndefined();

    const cancel = mock(async () => {},);
    const cancellable = makeJob(owner, { chatId, cancel, },);
    storeVideoJob(cancellable,);
    const cancelRes = await handleJobCancel(cancellable.id, owner,);
    expect(cancelRes.status,).toBe(200,);
    expect(cancel,).toHaveBeenCalledTimes(1,);
  });

  test("unpaused chat keeps job retry and defer available", async () => {
    const owner = `user-${randomUUID()}`;
    const chatId = await seedChat(owner, false,);
    const job = makeJob(owner, { chatId, },);
    storeVideoJob(job,);

    const deferRes = await handleJobDefer(job.id, owner, { scheduledFor: Date.now() + 60_000, }, fixture.db,);
    expect(deferRes.status,).toBe(200,);

    const resume = mock(() => {},);
    job.resume = resume;
    const retryRes = await handleJobRetry(job.id, owner, {
      database: fixture.db,
      submit: mock(async () => new Response(null, { status: 202, },)),
    },);

    expect(retryRes.status,).toBe(200,);
    expect(resume,).toHaveBeenCalledTimes(1,);
  });

  test("a foreign job in a paused chat still reads as 404", async () => {
    const owner = `user-${randomUUID()}`;
    const chatId = await seedChat(owner, true,);
    const foreign = makeJob(owner, { chatId, },);
    storeVideoJob(foreign,);
    const deps = {
      database: fixture.db,
      submit: mock(async () => new Response(null, { status: 202, },)),
    };

    expect((await handleJobCancel(foreign.id, "intruder",)).status,).toBe(404,);
    expect((await handleJobDefer(foreign.id, "intruder", {}, fixture.db,)).status,).toBe(404,);
    expect((await handleJobRetry(foreign.id, "intruder", deps,)).status,).toBe(404,);
  });

  test("parseDeferTarget accepts the inclusive delay window and rejects invalid input", () => {
    const now = 1_700_000_000_000;

    expect(parseDeferTarget(undefined, now,),).toBeNull();
    expect(parseDeferTarget(null, now,),).toBeNull();
    expect(parseDeferTarget(now + DEFER_MIN_MS, now,),).toBe(now + DEFER_MIN_MS,);
    expect(parseDeferTarget(now + DEFER_MAX_MS, now,),).toBe(now + DEFER_MAX_MS,);
    expect(parseDeferTarget(now + DEFER_MIN_MS - 1, now,),).toBeUndefined();
    expect(parseDeferTarget(now + DEFER_MAX_MS + 1, now,),).toBeUndefined();
    expect(parseDeferTarget(now - 1, now,),).toBeUndefined();
    expect(parseDeferTarget("tomorrow", now,),).toBeUndefined();
    expect(parseDeferTarget(Number.NaN, now,),).toBeUndefined();
    expect(parseDeferTarget(Number.POSITIVE_INFINITY, now,),).toBeUndefined();
  });
});
