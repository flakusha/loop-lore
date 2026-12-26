// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, afterEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import {
  actorEmotionAvatars,
  actorEmotionAvatarsFactory,
  type ActorEmotionAvatarsState,
  type EmotionAvatarJob,
} from "./actor-emotion-avatars";

// ── Mock ../htmx (must precede importing ./actor-emotion-avatars) ──
type ApiFetchMock = (url: string, opts?: RequestInit,) => Promise<Response>;
let calls: { url: string; opts: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: ((url: string, opts?: RequestInit,) => {
      calls.push({ url, opts: opts ?? {}, },);
      return handler(url, opts,);
    }) satisfies ApiFetchMock,
  }),);
}

// ── Fake EventSource (no real network; connectJobStream only needs the shape) ──
type StreamListener = (event: MessageEvent,) => void;

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  closed = false;
  closeCount = 0;
  onerror: (() => void) | null = null;
  private listeners: Record<string, StreamListener[]> = {};

  constructor(url: string,) {
    this.url = url;
    FakeEventSource.instances.push(this,);
  }

  addEventListener(type: string, listener: StreamListener,) {
    (this.listeners[type] ??= []).push(listener,);
  }

  close() {
    this.closed = true;
    this.closeCount++;
  }

  /** Test helper: dispatch a synthetic event to registered listeners. */
  emit(type: string, data: string,) {
    for (const listener of this.listeners[type] ?? []) {
      listener({ data, } as MessageEvent,);
    }
  }
}

const realEventSource = (globalThis as Record<string, unknown>)["EventSource"];
(globalThis as Record<string, unknown>)["EventSource"] = FakeEventSource;

const baseCtx = (): ActorEmotionAvatarsState => {
  const state = Object.create(actorEmotionAvatars,) as ActorEmotionAvatarsState;
  state._eaActorId = null;
  state.jobs = [];
  state.jobsLoading = false;
  state.jobsError = "";
  state.baseAvatarId = "";
  state.selectedEmotions = [];
  state.promptPrefix = "";
  state.negativePrompt = "";
  state.seed = null;
  state.reuseSeed = false;
  state.variants = [];
  state.emotionTypes = [];
  state.busy = false;
  state.message = "";
  state.error = "";
  state.pollIntervalMs = 2_000;
  state._pollHandle = null;
  state._pollInterval = null;
  state._eaStreams = new Map();
  return state;
};

afterEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  FakeEventSource.instances = [];
},);

afterAll(() => {
  if (realEventSource === undefined) {
    delete (globalThis as Record<string, unknown>)["EventSource"];
  } else {
    (globalThis as Record<string, unknown>)["EventSource"] = realEventSource;
  }
},);

const sampleJob = (over: Partial<EmotionAvatarJob> = {},): EmotionAvatarJob => ({
  id: "job-1",
  actorId: "actor-1",
  status: "running",
  baseAvatarId: "av-1",
  emotions: ["happy",],
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  ...over,
});

describeOrSkip("actorEmotionAvatars.setActorId", () => {
  test("binds and clears prior state", () => {
    const ctx = baseCtx();
    ctx.setActorId("actor-1",);
    expect(ctx._eaActorId,).toBe("actor-1",);
    expect(ctx.jobs,).toEqual([],);
  });

  test("no-op when actor unchanged", () => {
    const ctx = baseCtx();
    ctx.setActorId("actor-1",);
    ctx.error = "old";
    ctx.setActorId("actor-1",);
    expect(ctx.error,).toBe("old",);
  });
},);

describeOrSkip("actorEmotionAvatars.isJobActive", () => {
  test("returns true for queued/running", () => {
    const ctx = baseCtx();
    expect(ctx.isJobActive(sampleJob({ status: "queued", },),),).toBe(true,);
    expect(ctx.isJobActive(sampleJob({ status: "running", },),),).toBe(true,);
  });

  test("returns false for terminal states", () => {
    const ctx = baseCtx();
    expect(ctx.isJobActive(sampleJob({ status: "completed", },),),).toBe(false,);
    expect(ctx.isJobActive(sampleJob({ status: "failed", },),),).toBe(false,);
    expect(ctx.isJobActive(sampleJob({ status: "cancelled", },),),).toBe(false,);
  });
},);

describeOrSkip("actorEmotionAvatars.isJobRegenerable", () => {
  test("is true only for failed/cancelled jobs", () => {
    const ctx = baseCtx();
    expect(ctx.isJobRegenerable(sampleJob({ status: "failed", },),),).toBe(true,);
    expect(ctx.isJobRegenerable(sampleJob({ status: "cancelled", },),),).toBe(true,);
    expect(ctx.isJobRegenerable(sampleJob({ status: "queued", },),),).toBe(false,);
    expect(ctx.isJobRegenerable(sampleJob({ status: "running", },),),).toBe(false,);
    expect(ctx.isJobRegenerable(sampleJob({ status: "completed", },),),).toBe(false,);
  });
},);

describeOrSkip("actorEmotionAvatars.listJobs", () => {
  test("no-op without actor", async () => {
    const ctx = baseCtx();
    await ctx.listJobs();
    expect(calls,).toHaveLength(0,);
  });

  test("populates jobs on 200 array", async () => {
    handler = async () => Response.json([sampleJob(), sampleJob({ id: "job-2", },),],);
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    await ctx.listJobs();
    expect(ctx.jobs.length,).toBe(2,);
    expect(ctx.jobsError,).toBe("",);
  });

  test("populates jobs on 200 wrapped payload", async () => {
    handler = async () => Response.json({ data: [sampleJob(),], },);
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    await ctx.listJobs();
    expect(ctx.jobs.length,).toBe(1,);
  });

  test("records error on non-200", async () => {
    handler = async () => Response.json({}, { status: 500, },);
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    await ctx.listJobs();
    expect(ctx.jobsError,).toBeTruthy();
    expect(ctx.jobs,).toEqual([],);
  });

  test("records error on network failure", async () => {
    handler = async () => {
      throw new Error("net",);
    };

    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    await ctx.listJobs();
    expect(ctx.jobsError,).toBeTruthy();
  });
},);

describeOrSkip("actorEmotionAvatars.toggleEmotion", () => {
  test("adds emotion to empty selection", () => {
    const ctx = baseCtx();
    ctx.toggleEmotion("happy",);
    expect(ctx.selectedEmotions,).toEqual(["happy",],);
  });

  test("removes emotion when already present", () => {
    const ctx = baseCtx();
    ctx.toggleEmotion("happy",);
    ctx.toggleEmotion("happy",);
    expect(ctx.selectedEmotions,).toEqual([],);
  });

  test("preserves order of independent emotions", () => {
    const ctx = baseCtx();
    ctx.toggleEmotion("happy",);
    ctx.toggleEmotion("sad",);
    expect(ctx.selectedEmotions,).toEqual(["happy", "sad",],);
  });
},);

describeOrSkip("actorEmotionAvatars.startGeneration", () => {
  test("no-op without actor", async () => {
    const ctx = baseCtx();
    ctx.baseAvatarId = "av-1";
    expect(await ctx.startGeneration(),).toBe(false,);
    expect(calls,).toHaveLength(0,);
  });

  test("errors on missing baseAvatarId", async () => {
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    expect(await ctx.startGeneration(),).toBe(false,);
    expect(ctx.error,).toBeTruthy();
    expect(calls,).toHaveLength(0,);
  });

  test("POSTs payload and triggers listJobs", async () => {
    handler = async () => Response.json({ jobId: "job-1", }, { status: 201, },);
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.baseAvatarId = "av-1";
    ctx.selectedEmotions = ["happy", "sad",];
    ctx.promptPrefix = "p";
    ctx.negativePrompt = "n";
    const ok = await ctx.startGeneration();
    expect(ok,).toBe(true,);
    const postCall = calls.find((c,) => c.opts.method === "POST");
    expect(postCall?.url,).toBe("/api/v1/actors/actor-1/emotion-avatars",);
    expect(JSON.parse(String(postCall?.opts.body ?? "{}",),),).toMatchObject({
      baseAvatarId: "av-1",
      emotions: ["happy", "sad",],
      promptPrefix: "p",
      negativePrompt: "n",
    },);
  });

  test("captures server message on non-200", async () => {
    handler = async () => Response.json({ message: "denied", }, { status: 403, },);
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.baseAvatarId = "av-1";
    expect(await ctx.startGeneration(),).toBe(false,);
    expect(ctx.error,).toBe("denied",);
  });

  test("records generic error on network failure", async () => {
    handler = async () => {
      throw new Error("net",);
    };

    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.baseAvatarId = "av-1";
    expect(await ctx.startGeneration(),).toBe(false,);
    expect(ctx.error,).toBeTruthy();
  });
},);

describeOrSkip("actorEmotionAvatars.cancelJob", () => {
  test("no-op without actor", async () => {
    const ctx = baseCtx();
    await ctx.cancelJob("job-1",);
    expect(calls,).toHaveLength(0,);
  });

  test("no-op without jobId", async () => {
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    await ctx.cancelJob("",);
    expect(calls,).toHaveLength(0,);
  });

  test("POSTs cancel + refreshes + reloads list", async () => {
    let callIdx = 0;
    handler = async (url: string,) => {
      callIdx++;
      if (url.endsWith("/cancel",) && callIdx === 1) {
        return Response.json({ ok: true, },);
      }

      if (url.endsWith("/jobs/job-1",)) {
        return Response.json(sampleJob({ status: "cancelled", },),);
      }

      if (url.endsWith("/jobs",)) {
        return Response.json([sampleJob({ status: "cancelled", },),],);
      }

      return Response.json({},);
    };

    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.jobs = [sampleJob(),];
    await ctx.cancelJob("job-1",);
    expect(calls.some((c,) => c.opts.method === "POST" && c.url.endsWith("/cancel",)),).toBe(true,);
  });

  test("captures server message on non-200", async () => {
    handler = async () => Response.json({ message: "forbidden", }, { status: 403, },);
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    await ctx.cancelJob("job-1",);
    expect(ctx.error,).toBe("forbidden",);
  });
},);

describeOrSkip("actorEmotionAvatars.refreshJob", () => {
  test("no-op without actor", async () => {
    const ctx = baseCtx();
    await ctx.refreshJob("job-1",);
    expect(calls,).toHaveLength(0,);
  });

  test("replaces existing job by id", async () => {
    handler = async () => Response.json(sampleJob({ status: "completed", },),);
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.jobs = [sampleJob({ status: "running", },),];
    await ctx.refreshJob("job-1",);
    expect(ctx.jobs[0]?.status,).toBe("completed",);
  });

  test("appends when id missing", async () => {
    handler = async () => Response.json(sampleJob({ id: "job-2", },),);
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.jobs = [];
    await ctx.refreshJob("job-2",);
    expect(ctx.jobs.length,).toBe(1,);
  });

  test("records nothing on non-200", async () => {
    handler = async () => Response.json({}, { status: 404, },);
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    await ctx.refreshJob("job-1",);
    expect(ctx.jobs,).toEqual([],);
  });
},);

describeOrSkip("actorEmotionAvatars.startPolling / stopPolling", () => {
  test("stopPolling is idempotent", () => {
    const ctx = baseCtx();
    ctx.stopPolling();
    ctx.stopPolling();
    expect(ctx._pollHandle,).toBeNull();
    expect(ctx._pollInterval,).toBeNull();
  });

  test("startPolling then stopPolling clears handles", () => {
    const ctx = baseCtx();
    ctx.startPolling();
    expect(ctx._pollHandle !== null || ctx._pollInterval !== null,).toBe(true,);
    ctx.stopPolling();
    expect(ctx._pollHandle,).toBeNull();
    expect(ctx._pollInterval,).toBeNull();
  });
},);

describeOrSkip("actorEmotionAvatarsFactory", () => {
  test("returns a fresh state bound to the actor", () => {
    const a = actorEmotionAvatarsFactory("actor-a",);
    const b = actorEmotionAvatarsFactory("actor-b",);
    expect(a,).not.toBe(b,);
    expect(a._eaActorId,).toBe("actor-a",);
    expect(b._eaActorId,).toBe("actor-b",);
  });
},);

describeOrSkip("actorEmotionAvatars teardown (init cleanup)", () => {
  const sleep = (ms: number,) => new Promise((resolve,) => setTimeout(resolve, ms,));

  /**
   * Route mocked API calls: the job list, the variants list and per-job
   * GETs. Per-job responses can be delayed to simulate an in-flight fetch.
   */
  const routeHandler = (job: EmotionAvatarJob, jobDelayMs = 0, jobs?: EmotionAvatarJob[],) => async (url: string,) => {
    if (url.endsWith("/jobs",)) { return Response.json(jobs ?? [job,],); }
    if (url.endsWith("/avatars",)) { return Response.json([],); }
    if (jobDelayMs > 0) { await sleep(jobDelayMs,); }
    return Response.json(job,);
  };

  test("teardown mid-job stops the poll and closes every stream exactly once", async () => {
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.pollIntervalMs = 30;
    ctx.jobs = [sampleJob(), sampleJob({ id: "job-2", },),];
    handler = routeHandler(sampleJob(), 0, [sampleJob(), sampleJob({ id: "job-2", },),],);

    const teardown = ctx.init();
    await sleep(150,);
    expect(ctx._pollInterval !== null || ctx._pollHandle !== null,).toBe(true,);
    expect(ctx._eaStreams.size,).toBe(2,);

    teardown();
    expect(ctx._pollHandle,).toBeNull();
    expect(ctx._pollInterval,).toBeNull();
    expect(ctx._eaStreams.size,).toBe(0,);
    expect(FakeEventSource.instances.map((s,) => s.closeCount),).toEqual([1, 1,],);

    // A still-alive poll would tick again within the interval.
    const fetchesAtTeardown = calls.length;
    await sleep(150,);
    expect(calls.length,).toBe(fetchesAtTeardown,);
    expect(FakeEventSource.instances.map((s,) => s.closeCount),).toEqual([1, 1,],);
  });

  test("a poll fetch resolving after teardown neither re-arms polling nor writes state", async () => {
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.pollIntervalMs = 30;
    ctx.jobs = [sampleJob(),];
    handler = routeHandler(sampleJob({ status: "completed", },), 200, [sampleJob(),],);

    const teardown = ctx.init();
    await sleep(120,);
    const fetchesBeforeTeardown = calls.length;
    teardown();

    await sleep(120,);
    expect(ctx._pollHandle,).toBeNull();
    expect(ctx._pollInterval,).toBeNull();
    expect(ctx.jobs[0]?.status,).toBe("running",);
    expect(calls.length,).toBe(fetchesBeforeTeardown,);
  });

  test("double teardown is harmless", async () => {
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.jobs = [sampleJob(),];
    handler = routeHandler(sampleJob(),);

    const teardown = ctx.init();
    await sleep(10,);
    teardown();
    teardown();
    expect(ctx._pollHandle,).toBeNull();
    expect(ctx._pollInterval,).toBeNull();
    expect(ctx._eaStreams.size,).toBe(0,);
    expect(FakeEventSource.instances.every((s,) => s.closeCount <= 1),).toBe(true,);
  });
},);

describeOrSkip("actorEmotionAvatars.seed", () => {
  const bodyOf = (call: { opts: RequestInit } | undefined,) => JSON.parse(String(call?.opts.body ?? "{}",),);

  test("forwards an explicit seed on the batch request", async () => {
    handler = async () => Response.json({ jobId: "job-1", }, { status: 201, },);
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.baseAvatarId = "av-1";
    ctx.selectedEmotions = ["happy",];
    ctx.seed = 4242;

    expect(await ctx.startGeneration(),).toBe(true,);
    const postCall = calls.find((c,) => c.opts.method === "POST");
    expect(bodyOf(postCall,),).toMatchObject({ seed: 4242, },);
  });

  test("reuse sends the strategy instead of a seed", async () => {
    handler = async () => Response.json({ jobId: "job-1", }, { status: 201, },);
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.baseAvatarId = "av-1";
    ctx.selectedEmotions = ["happy",];
    ctx.seed = 4242;
    ctx.reuseSeed = true;

    expect(await ctx.startGeneration(),).toBe(true,);
    const postCall = calls.find((c,) => c.opts.method === "POST");
    expect(bodyOf(postCall,),).toMatchObject({ seedStrategy: "reuse", },);
    expect(bodyOf(postCall,).seed,).toBeUndefined();
  });

  test("an empty seed is not sent", async () => {
    handler = async () => Response.json({ jobId: "job-1", }, { status: 201, },);
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.baseAvatarId = "av-1";
    ctx.selectedEmotions = ["happy",];
    ctx.seed = null;

    expect(await ctx.startGeneration(),).toBe(true,);
    const postCall = calls.find((c,) => c.opts.method === "POST");
    expect(bodyOf(postCall,).seed,).toBeUndefined();
    expect(bodyOf(postCall,).seedStrategy,).toBeUndefined();
  });
},);

describeOrSkip("actorEmotionAvatars.regenerate", () => {
  const bodyOf = (call: { opts: RequestInit } | undefined,) => JSON.parse(String(call?.opts.body ?? "{}",),);

  test("re-rolls the given emotions with a slot replace", async () => {
    handler = async () => Response.json({ jobId: "job-2", }, { status: 201, },);
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";

    expect(await ctx.regenerate(["happy",],),).toBe(true,);
    const postCall = calls.find((c,) => c.opts.method === "POST");
    expect(postCall?.url,).toBe("/api/v1/actors/actor-1/emotion-avatars/regenerate",);
    expect(bodyOf(postCall,),).toEqual({ emotions: ["happy",], replace: "slot", },);
  });

  test("regenerate without emotions re-rolls the full batch", async () => {
    handler = async () => Response.json({ jobId: "job-3", }, { status: 201, },);
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";

    expect(await ctx.regenerate(),).toBe(true,);
    const postCall = calls.find((c,) => c.opts.method === "POST");
    expect(bodyOf(postCall,),).toEqual({ replace: "slot", },);
  });

  test("surfaces the server message on a rejected re-roll", async () => {
    handler = async () => Response.json({ message: "baseAvatarId is required", }, { status: 400, },);
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";

    expect(await ctx.regenerate(["happy",],),).toBe(false,);
    expect(ctx.error,).toBe("baseAvatarId is required",);
  });

  test("no-op without an actor", async () => {
    const ctx = baseCtx();
    expect(await ctx.regenerate(["happy",],),).toBe(false,);
    expect(calls,).toHaveLength(0,);
  });
},);

describeOrSkip("actorEmotionAvatars.loadVariants", () => {
  test("keeps only the base emotion variants", async () => {
    handler = async (url,) =>
      url.endsWith("/avatars",)
        ? Response.json([
          { id: "a1", assetId: "as-1", label: "happy", outfitId: null, tags: { emotion: "happy", }, },
          { id: "a2", assetId: "as-2", label: "sad", outfitId: "outfit-1", tags: { emotion: "sad", }, },
          { id: "a3", assetId: "as-3", label: "base", outfitId: null, tags: {}, },
        ],)
        : Response.json([],);

    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    await ctx.loadVariants();

    expect(ctx.variants,).toEqual([
      { id: "a1", assetId: "as-1", label: "happy", emotion: "happy", },
    ],);
  });
},);

describeOrSkip("actorEmotionAvatars.connectJobStream", () => {
  const sleep = (ms: number,) => new Promise((resolve,) => setTimeout(resolve, ms,));

  /**
   * @returns {FakeEventSource}
   */
  function lastSource(): FakeEventSource {
    const source = FakeEventSource.instances[FakeEventSource.instances.length - 1];
    if (!source) { throw new Error("no EventSource opened",); }
    return source;
  }

  test("opens an EventSource for the job and applies progress events", () => {
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.jobs = [sampleJob(),];
    ctx.connectJobStream("job-1",);

    const source = lastSource();
    expect(source.url,).toBe("/api/v1/actors/actor-1/emotion-avatars/jobs/job-1/stream",);
    expect(ctx._eaStreams.get("job-1",),).toBe(source as unknown as EventSource,);

    source.emit("progress", JSON.stringify({ jobId: "job-1", done: 1, total: 2, status: "running", },),);
    expect(ctx.jobs[0]?.progress,).toEqual(
      { jobId: "job-1", done: 1, total: 2, status: "running", },
    );
  });

  test("closes the stream and refreshes when the job reaches a terminal state", async () => {
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.jobs = [sampleJob(),];
    handler = async () => Response.json(sampleJob({ status: "completed", },),);
    ctx.connectJobStream("job-1",);
    const source = lastSource();

    source.emit("progress", JSON.stringify({ jobId: "job-1", done: 2, total: 2, status: "completed", },),);
    expect(source.closed,).toBe(true,);
    expect(ctx._eaStreams.has("job-1",),).toBe(false,);

    await sleep(10,);
    expect(ctx.jobs[0]?.status,).toBe("completed",);
  });

  test("closes the stream on the done event", () => {
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.jobs = [sampleJob(),];
    ctx.connectJobStream("job-1",);
    const source = lastSource();

    source.emit("done", "{}",);
    expect(source.closed,).toBe(true,);
    expect(ctx._eaStreams.has("job-1",),).toBe(false,);
  });

  test("ignores events that arrive after the actor switched", () => {
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.jobs = [sampleJob(),];
    ctx.connectJobStream("job-1",);
    const source = lastSource();

    ctx.setActorId("actor-2",);
    expect(source.closed,).toBe(true,);

    source.emit("progress", JSON.stringify({ jobId: "job-1", done: 1, total: 2, status: "running", },),);
    expect(ctx.jobs.length,).toBe(0,);
  });

  test("replaces an existing stream for the same job", () => {
    const ctx = baseCtx();
    ctx._eaActorId = "actor-1";
    ctx.jobs = [sampleJob(),];
    ctx.connectJobStream("job-1",);
    const first = lastSource();
    ctx.connectJobStream("job-1",);
    const second = lastSource();

    expect(first.closed,).toBe(true,);
    expect(ctx._eaStreams.get("job-1",),).toBe(second as unknown as EventSource,);
  });
},);
