// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Owned resources: the apiFetch global is the only shared state. Each test
// installs its own mock and restores the original in `finally`, so tests are
// independent of order and can run alongside other admin suites.
import "./i18n.test-helper";
import { expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import {
  buildHarnessQueueEnqueuePayload,
  canCancelHarnessQueueTurn,
  canInterruptHarnessQueueTurn,
  canPrioritiseHarnessQueueTurn,
  createAdminHarnessQueue,
  formatHarnessQueueDetails,
  formatHarnessQueueStatusLine,
  formatProfileOccupancy,
  formatSharedAdmission,
  groupHarnessQueueRowsByChat,
  HARNESS_QUEUE_STATUSES,
  harnessQueueErrorMessage,
  type HarnessQueueTurn,
  parseHarnessQueuePriority,
  toHarnessProfileOptions,
  toHarnessQueueRow,
} from "./admin-harness-queue";
import {
  connectHarnessStream as connectStreamDirect,
  disconnectHarnessStream as disconnectStreamDirect,
  formatHarnessStreamFrame as formatStreamFrameDirect,
  parseHarnessStreamFrame as parseStreamFrameDirect,
} from "./admin-harness-stream";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock };

interface RecordedCall {
  url: string;
  opts?: RequestInit;
}

/** Install a per-test fetch mock; always restores the previous global. */
async function withFetch<T,>(
  handler: ApiFetchMock,
  body: (calls: RecordedCall[],) => Promise<T> | T,
): Promise<T> {
  const original = g.apiFetch;
  const calls: RecordedCall[] = [];
  g.apiFetch = (url: string, opts?: RequestInit,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  try {
    return await body(calls,);
  } finally {
    g.apiFetch = original;
  }
}

/** One queued row; ids are unique per test so parallel runs cannot collide. */
function queued(id: string,): HarnessQueueTurn {
  return {
    id,
    batchId: `batch-${id}`,
    profile: "omp",
    prompt: "hello",
    chatId: `chat-${id}`,
    actorId: `actor-${id}`,
    createdAt: "2026-11-22 10:00:00",
    priority: 0,
    status: "queued",
    details: "",
  };
}

test("enqueue payload carries every optional field when filled", () => {
  const result = buildHarnessQueueEnqueuePayload({
    profile: " omp ",
    prompt: " hi ",
    chatId: " chat ",
    actorId: " actor ",
    turnKey: " key-1 ",
    model: " zai/flash ",
    priority: " 2 ",
    deadline: "2026-12-05T10:00:00Z",
    worktreeRef: " queue-optional ",
    batchId: " batch-1 ",
  },);

  expect(result.ok,).toBe(true,);
  if (!result.ok) { return; }
  expect(result.payload,).toEqual({
    turns: [{
      profile: "omp",
      prompt: "hi",
      chatId: "chat",
      actorId: "actor",
      turnKey: "key-1",
      model: "zai/flash",
      priority: 2,
      deadline: "2026-12-05T10:00:00.000Z",
      worktreeRef: "queue-optional",
    },],
    batchId: "batch-1",
  },);
});

test("enqueue payload omits blank optionals and refuses invalid ones", () => {
  const required = { profile: "omp", prompt: "hi", chatId: "chat", actorId: "actor", };
  const blank = buildHarnessQueueEnqueuePayload({
    ...required,
    turnKey: " ",
    model: "",
    priority: "",
    deadline: "",
    worktreeRef: "  ",
    batchId: "",
  },);

  expect(blank,).toEqual({ ok: true, payload: { turns: [required,], }, },);

  const base = {
    ...required,
    turnKey: "",
    model: "",
    priority: "",
    deadline: "",
    worktreeRef: "",
    batchId: "",
  };

  expect(buildHarnessQueueEnqueuePayload({ ...base, priority: "NaN", },),).toEqual({
    ok: false,
    reason: "optional",
  },);

  expect(buildHarnessQueueEnqueuePayload({ ...base, deadline: "2026-12-05", },),).toEqual({
    ok: false,
    reason: "optional",
  },);
});

test("cancel is offered only for queued turns", () => {
  expect(canCancelHarnessQueueTurn(queued("qf-guard-queued",),),).toBe(true,);
  for (const status of ["running", "completed", "failed", "cancelled",] as const) {
    expect(canCancelHarnessQueueTurn({ ...queued("qf-guard-other",), status, },),).toBe(false,);
  }
});

test("load lists turns from the read route", async () => {
  await withFetch(
    async () => Response.json({ items: [{ ...queued("qf-load-1",), priority: 7, },], },),
    async (calls,) => {
      const state = createAdminHarnessQueue();
      await state.init();
      expect(calls.map((call,) => call.url),).toEqual([
        "/api/v1/harness/queue?limit=200",
        "/api/v1/admin/generation/pause",
      ],);

      expect(state.rows.map((row,) => row.id),).toEqual(["qf-load-1",],);
      expect(state.rows[0]!.priority,).toBe(7,);
      expect(state.error,).toBe("",);
      expect(state.loading,).toBe(false,);
    },
  );
});

test("init marks the panel paused from the admin pause route", async () => {
  await withFetch(
    async (url,) =>
      url === "/api/v1/admin/generation/pause"
        ? Response.json({ paused: true, key: "generation_paused", updatedAt: "2026-12-19T00:00:00Z", },)
        : Response.json({ items: [], },),
    async (calls,) => {
      const state = createAdminHarnessQueue();
      await state.init();
      expect(state.generationPaused,).toBe(true,);

      state.profile = "omp";
      state.prompt = "hello";
      state.chatId = "chat-paused";
      state.actorId = "actor-paused";
      await state.enqueue();

      expect(state.error,).toBe("Generation is paused by the operator - try again later.",);
      expect(calls.filter((call,) => call.opts?.method === "POST"),).toHaveLength(0,);
    },
  );
});

test("enqueue surfaces the paused 409 and flips the banner", async () => {
  await withFetch(
    async (url, opts,) => {
      if (opts?.method === "POST") {
        throw Object.assign(new Error("Conflict",), {
          status: 409,
          body: { error: "Generation is paused by the operator - try again later", },
        },);
      }

      return url === "/api/v1/admin/generation/pause"
        ? Response.json({ paused: false, key: "generation_paused", updatedAt: null, },)
        : Response.json({ items: [], },);
    },
    async () => {
      const state = createAdminHarnessQueue();
      await state.init();
      state.profile = "omp";
      state.prompt = "hello";
      state.chatId = "chat-409";
      state.actorId = "actor-409";
      await state.enqueue();

      expect(state.generationPaused,).toBe(true,);
      expect(state.error,).toBe("Generation is paused by the operator - try again later",);
      expect(state.submitting,).toBe(false,);
    },
  );
});

test("status line counts present statuses in fixed order", () => {
  const rows = [
    queued("qf-status-1",),
    { ...queued("qf-status-2",), status: "running" as const, },
    { ...queued("qf-status-3",), status: "failed" as const, },
    queued("qf-status-4",),
  ];

  expect(formatHarnessQueueStatusLine(rows,),).toBe("queued 2 · running 1 · failed 1",);
  expect(formatHarnessQueueStatusLine([],),).toBe("",);
});

test("load fills the status line from the loaded rows", async () => {
  await withFetch(
    async () => Response.json({ items: [{ ...queued("qf-load-status",), priority: 1, },], },),
    async () => {
      const state = createAdminHarnessQueue();
      await state.load();
      expect(state.statusLine,).toBe("queued 1",);
    },
  );
});

test("profile suggestions sort by flavor then name and fetch only once", async () => {
  const settings = {
    enabled: true,
    profiles: [
      {
        name: "omp-main",
        flavor: "omp",
        transport: "acp",
        usageClasses: ["api",],
        subscriptionBacked: false,
        noteKey: "harness.tos.note.omp",
        tosGrayzoneAcknowledged: false,
        availability: { available: true, version: "omp 1.2.3", },
      },
      {
        name: "cc-sub",
        flavor: "claude-code",
        transport: "acp",
        usageClasses: ["api",],
        subscriptionBacked: true,
        noteKey: "harness.tos.note.claude-code",
        tosGrayzoneAcknowledged: true,
        availability: { available: true, version: "cc 2.0", },
      },
    ],
  };

  await withFetch(async () => Response.json(settings,), async (calls,) => {
    const state = createAdminHarnessQueue();
    await state.loadProfileOptions();
    await state.loadProfileOptions();
    expect(state.profileOptions,).toEqual([
      { name: "cc-sub", flavor: "claude-code", },
      { name: "omp-main", flavor: "omp", },
    ],);

    expect(calls.filter((call,) => call.url === "/api/v1/harness/settings"),).toHaveLength(1,);
  },);

  expect(toHarnessProfileOptions([],),).toEqual([],);
});

test("groupHarnessQueueRowsByChat groups by chat in first-appearance order", () => {
  const a = { ...queued("a",), chatId: "chat-1", };
  const b = { ...queued("b",), chatId: "chat-2", };
  const c = { ...queued("c",), chatId: "chat-1", };
  const groups = groupHarnessQueueRowsByChat([a, b, c,],);
  expect(groups.map((g,) => g.chatId),).toEqual(["chat-1", "chat-2",],);
  expect(groups[0]?.turns.map((t,) => t.id),).toEqual(["a", "c",],);
  expect(groups[1]?.turns.map((t,) => t.id),).toEqual(["b",],);
  expect(groupHarnessQueueRowsByChat([],),).toEqual([],);
});

test("load reports an unexpected response shape instead of an empty table", async () => {
  await withFetch(async () => Response.json({},), async () => {
    const state = createAdminHarnessQueue();
    await state.init();
    expect(state.rows,).toEqual([],);
    expect(state.error,).toBe("Unexpected harness response shape — see the console for details.",);
  },);
});

test("load surfaces a failed turn's reason and the shared admission occupancy", async () => {
  await withFetch(async () =>
    Response.json({
      items: [{
        ...queued("qf-failed-1",),
        status: "failed",
        startedAt: null,
        finishedAt: "2026-11-22 10:05:00",
        errorCode: "harness_disabled",
        errorMessage: "the harness is disabled for profile omp",
      },],
      occupancy: { shared: { inUse: 3, ceiling: 10, }, byProfile: [], },
    },), async () => {
    const state = createAdminHarnessQueue();
    await state.init();
    expect(state.rows[0]!.errorCode,).toBe("harness_disabled",);
    expect(state.rows[0]!.errorMessage,).toBe("the harness is disabled for profile omp",);
    expect(state.sharedAdmission,).toBe(
      "Shared admission (harness turns, agent worktrees, model backends): 3 of 10 slots in use",
    );
  },);
});

test("load says the shared admission budget is disabled when no ceiling is set", async () => {
  await withFetch(
    async () => Response.json({ items: [], occupancy: { shared: { inUse: 0, ceiling: null, }, byProfile: [], }, },),
    async () => {
      const state = createAdminHarnessQueue();
      await state.init();
      expect(state.sharedAdmission,).toBe(
        "Shared admission (harness turns, agent worktrees, model backends): disabled (no ceiling configured)",
      );
    },
  );
});

test("load shows per-profile occupancy beside the shared admission line", async () => {
  await withFetch(async () =>
    Response.json({
      items: [queued("qf-profile-1",),],
      occupancy: {
        shared: { inUse: 3, ceiling: 10, },
        byProfile: [
          { profile: "omp", queued: 2, running: 1, },
          { profile: "codex", queued: 0, running: 3, },
        ],
      },
    },), async () => {
    const state = createAdminHarnessQueue();
    await state.init();
    expect(state.profileAdmission,).toBe("omp: 2 queued, 1 running · codex: 0 queued, 3 running",);
    expect(state.sharedAdmission,).toBe(
      "Shared admission (harness turns, agent worktrees, model backends): 3 of 10 slots in use",
    );
  },);
});

test("load renders no per-profile strip when no profile is occupied", async () => {
  await withFetch(
    async () => Response.json({ items: [], occupancy: { shared: { inUse: 0, ceiling: null, }, byProfile: [], }, },),
    async () => {
      const state = createAdminHarnessQueue();
      await state.init();
      expect(state.profileAdmission,).toBe("",);
    },
  );
});

test("load rejects a malformed per-profile occupancy shape", async () => {
  await withFetch(async () =>
    Response.json({
      items: [],
      occupancy: {
        shared: { inUse: 0, ceiling: 10, },
        byProfile: [{ profile: "omp", queued: "2", running: 1, },],
      },
    },), async () => {
    const state = createAdminHarnessQueue();
    await state.init();
    expect(state.rows,).toEqual([],);
    expect(state.profileAdmission,).toBe("",);
    expect(state.sharedAdmission,).toBe("",);
    expect(state.error,).toBe("Unexpected harness response shape — see the console for details.",);
  },);
});

test("load renders started, finished and result details for a completed turn", async () => {
  await withFetch(async () =>
    Response.json({
      items: [{
        ...queued("qf-detail-completed",),
        status: "completed",
        startedAt: "2026-11-22 10:01:00",
        finishedAt: "2026-11-22 10:05:00",
        resultMessageId: "msg-42",
      },],
    },), async () => {
    const state = createAdminHarnessQueue();
    await state.init();
    expect(state.rows[0]!.startedAt,).toBe("2026-11-22 10:01:00",);
    expect(state.rows[0]!.finishedAt,).toBe("2026-11-22 10:05:00",);
    expect(state.rows[0]!.resultMessageId,).toBe("msg-42",);
    expect(state.rows[0]!.details,).toBe(
      "Started 2026-11-22 10:01:00 · Finished 2026-11-22 10:05:00 · Result message msg-42",
    );
  },);
});

test("load renders only the fields a failed or cancelled turn sent", async () => {
  await withFetch(async () =>
    Response.json({
      items: [
        {
          ...queued("qf-detail-failed",),
          status: "failed",
          startedAt: null,
          finishedAt: "2026-11-22 10:05:00",
          errorCode: "harness_disabled",
          errorMessage: "disabled",
        },
        {
          ...queued("qf-detail-cancelled",),
          status: "cancelled",
          finishedAt: null,
        },
      ],
    },), async () => {
    const state = createAdminHarnessQueue();
    await state.init();
    expect(state.rows[0]!.details,).toBe("Finished 2026-11-22 10:05:00",);
    expect(state.rows[0]!.errorMessage,).toBe("disabled",);
    expect(state.rows[1]!.details,).toBe("",);
  },);
});

test("load renders no detail line for a queued turn and rejects malformed detail fields", async () => {
  await withFetch(async () => Response.json({ items: [queued("qf-detail-queued",),], },), async () => {
    const state = createAdminHarnessQueue();
    await state.init();
    expect(state.rows[0]!.details,).toBe("",);
  },);

  await withFetch(async () =>
    Response.json({
      items: [{
        ...queued("qf-detail-malformed",),
        status: "completed",
        startedAt: "2026-11-22 10:01:00",
        finishedAt: "2026-11-22 10:05:00",
        resultMessageId: 42,
      },],
    },), async () => {
    const state = createAdminHarnessQueue();
    await state.init();
    expect(state.rows,).toEqual([],);
    expect(state.error,).toBe("Unexpected harness response shape — see the console for details.",);
  },);
});

test("load maps a 403 to a message instead of crashing", async () => {
  await withFetch(async () => {
    throw Object.assign(new Error("Forbidden",), { status: 403, },);
  }, async () => {
    const state = createAdminHarnessQueue();
    await state.init();
    expect(state.error,).toBe("You do not have permission to use the harness queue.",);
    expect(state.rows,).toEqual([],);
    expect(state.loading,).toBe(false,);
  },);
});

test("load maps a 401 to a message instead of crashing", async () => {
  await withFetch(async () => {
    throw new Error("Unauthorized",);
  }, async () => {
    const state = createAdminHarnessQueue();
    await state.init();
    expect(state.error,).toBe("Your session is not authorized for the harness queue.",);
    expect(state.rows,).toEqual([],);
  },);
});

test("load shows the server reason for another failure", async () => {
  await withFetch(async () => {
    throw Object.assign(new Error("boom",), { status: 500, body: { error: "queue not composed", }, },);
  }, async () => {
    const state = createAdminHarnessQueue();
    await state.init();
    expect(state.error,).toBe("queue not composed",);
  },);
});

test("enqueue posts one turn and reloads the list", async () => {
  await withFetch(async (url,) =>
    url.includes("/harness/queue?",)
      ? Response.json({ items: [queued("qf-enqueue-1",),], },)
      : Response.json({ batchId: "batch-qf", turnIds: ["qf-enqueue-1",], },), async (calls,) => {
    const state = createAdminHarnessQueue();
    state.profile = "omp";
    state.prompt = "  hello  ";
    state.chatId = "chat-qf-enqueue-1";
    state.actorId = "actor-qf-enqueue-1";
    await state.enqueue();
    expect(calls.map((call,) => call.url),).toEqual([
      "/api/v1/harness/queue",
      "/api/v1/harness/queue?limit=200",
    ],);

    expect(calls[0]!.opts?.method,).toBe("POST",);
    expect(JSON.parse(String(calls[0]!.opts?.body,),),).toEqual({
      turns: [{
        profile: "omp",
        prompt: "hello",
        chatId: "chat-qf-enqueue-1",
        actorId: "actor-qf-enqueue-1",
      },],
    },);

    expect(state.message,).toBe("Turn enqueued.",);
    expect(state.prompt,).toBe("",);
    expect(state.submitting,).toBe(false,);
  },);
});

test("enqueue refuses an incomplete form without a request", async () => {
  await withFetch(async () => {
    throw new Error("should not be called",);
  }, async (calls,) => {
    const state = createAdminHarnessQueue();
    await state.enqueue();
    expect(calls,).toEqual([],);
    expect(state.error,).toBe("Profile, prompt, chat ID and actor ID are all required.",);
  },);
});

test("enqueue shows its own fallback on a reasonless failure", async () => {
  await withFetch(async () => {
    throw Object.assign(new Error("network down",), { status: 500, },);
  }, async () => {
    const state = createAdminHarnessQueue();
    state.profile = "omp";
    state.prompt = "hello";
    state.chatId = "chat-qf-enqueue-fail";
    state.actorId = "actor-qf-enqueue-fail";
    await state.enqueue();
    expect(state.error,).toBe("Failed to enqueue the turn.",);
    expect(state.submitting,).toBe(false,);
  },);
});

test("cancel posts to the turn route and reloads", async () => {
  await withFetch(async (url,) =>
    url.includes("/turns/",)
      ? Response.json({ ok: true, },)
      : Response.json({ items: [], },), async (calls,) => {
    const state = createAdminHarnessQueue();
    state.rows = [queued("qf-cancel-1",),];
    await state.cancel("qf-cancel-1",);
    expect(calls.map((call,) => call.url),).toEqual([
      "/api/v1/harness/queue/turns/qf-cancel-1/cancel",
      "/api/v1/harness/queue?limit=200",
    ],);

    expect(calls[0]!.opts?.method,).toBe("POST",);
    expect(state.message,).toBe("Turn cancelled.",);
    expect(state.cancellingId,).toBe(null,);
  },);
});

test("cancel refuses a running turn without a request", async () => {
  await withFetch(async () => {
    throw new Error("should not be called",);
  }, async (calls,) => {
    const state = createAdminHarnessQueue();
    state.rows = [{ ...queued("qf-cancel-running",), status: "running", },];
    await state.cancel("qf-cancel-running",);
    expect(calls,).toEqual([],);
    expect(state.rows[0]!.status,).toBe("running",);
  },);
});

test("cancel keeps a 409 conflict as an error state", async () => {
  await withFetch(async () => {
    throw Object.assign(new Error("Conflict",), {
      status: 409,
      body: { message: "only a queued turn can be cancelled", },
    },);
  }, async (calls,) => {
    const state = createAdminHarnessQueue();
    state.rows = [queued("qf-cancel-conflict",),];
    await state.cancel("qf-cancel-conflict",);
    expect(calls,).toHaveLength(1,);
    expect(state.error,).toBe("only a queued turn can be cancelled",);
    expect(state.cancellingId,).toBe(null,);
  },);
});

test("priority edit and interrupt are offered only in their valid states", () => {
  expect(canPrioritiseHarnessQueueTurn(queued("qf-guard-prio",),),).toBe(true,);
  expect(canInterruptHarnessQueueTurn({ ...queued("qf-guard-int",), status: "running", },),).toBe(true,);
  for (const status of ["running", "completed", "failed", "cancelled",] as const) {
    expect(canPrioritiseHarnessQueueTurn({ ...queued("qf-guard-prio2",), status, },),).toBe(false,);
  }

  for (const status of ["queued", "completed", "failed", "cancelled",] as const) {
    expect(canInterruptHarnessQueueTurn({ ...queued("qf-guard-int2",), status, },),).toBe(false,);
  }

  expect(parseHarnessQueuePriority(" 3 ",),).toBe(3,);
  expect(parseHarnessQueuePriority("-1",),).toBe(-1,);
  expect(parseHarnessQueuePriority("",),).toBe(null,);
  expect(parseHarnessQueuePriority("2.5",),).toBe(null,);
  expect(parseHarnessQueuePriority("soon",),).toBe(null,);
});

test("load composes the status filter with the limit", async () => {
  await withFetch(async () => Response.json({ items: [], },), async (calls,) => {
    const state = createAdminHarnessQueue();
    state.statusFilter = "running";
    await state.load();
    expect(calls.map((call,) => call.url),).toEqual([
      "/api/v1/harness/queue?limit=200&status=running",
    ],);
  },);
});

test("text filter narrows loaded rows and clears to all without a request", () => {
  const state = createAdminHarnessQueue();
  state.rows = [
    { ...queued("qf-text-a",), prompt: "alpha prompt", },
    { ...queued("qf-text-b",), profile: "beta-profile", },
  ];

  state.groupedRows = groupHarnessQueueRowsByChat(state.rows,);

  expect(state.filteredGroups().flatMap((group,) => group.turns).map((row,) => row.id),).toEqual([
    "qf-text-a",
    "qf-text-b",
  ],);

  state.filterText = "  BETA  ";
  expect(state.filteredGroups().flatMap((group,) => group.turns).map((row,) => row.id),).toEqual([
    "qf-text-b",
  ],);

  state.filterText = "";
  expect(state.filteredGroups().flatMap((group,) => group.turns),).toHaveLength(2,);
});

test("every offered status filter round-trips into the queue query", async () => {
  for (const status of HARNESS_QUEUE_STATUSES) {
    await withFetch(async () => Response.json({ items: [], },), async (calls,) => {
      const state = createAdminHarnessQueue();
      state.statusFilter = status;
      await state.load();
      expect(calls.map((call,) => call.url),).toEqual([
        `/api/v1/harness/queue?limit=200&status=${status}`,
      ],);
    },);
  }
});

test("setPriority posts the integer priority and reloads", async () => {
  await withFetch(async (url,) =>
    url.includes("/turns/",)
      ? Response.json({ ok: true, },)
      : Response.json({ items: [], },), async (calls,) => {
    const state = createAdminHarnessQueue();
    state.rows = [queued("qf-prio-1",),];
    await state.setPriority("qf-prio-1", " 7 ",);
    expect(calls.map((call,) => call.url),).toEqual([
      "/api/v1/harness/queue/turns/qf-prio-1/priority",
      "/api/v1/harness/queue?limit=200",
    ],);

    expect(JSON.parse(String(calls[0]!.opts?.body,),),).toEqual({ priority: 7, },);
    expect(state.message,).toBe("Priority updated.",);
    expect(state.actingId,).toBe(null,);
  },);
});

test("setPriority refuses invalid input and non-queued turns without a request", async () => {
  await withFetch(async () => {
    throw new Error("should not be called",);
  }, async (calls,) => {
    const state = createAdminHarnessQueue();
    state.rows = [queued("qf-prio-invalid",),];
    await state.setPriority("qf-prio-invalid", "high",);
    expect(calls,).toEqual([],);
    expect(state.error,).toBe("Priority must be an integer.",);

    state.rows = [{ ...queued("qf-prio-running",), status: "running", },];
    await state.setPriority("qf-prio-running", "3",);
    expect(calls,).toEqual([],);
  },);
});

test("setPriority keeps a 409 conflict visible", async () => {
  await withFetch(async () => {
    throw Object.assign(new Error("Conflict",), {
      status: 409,
      body: { message: "only a queued turn can be reprioritised", },
    },);
  }, async (calls,) => {
    const state = createAdminHarnessQueue();
    state.rows = [queued("qf-prio-conflict",),];
    await state.setPriority("qf-prio-conflict", "3",);
    expect(calls,).toHaveLength(1,);
    expect(state.error,).toBe("only a queued turn can be reprioritised",);
    expect(state.actingId,).toBe(null,);
  },);
});

test("interrupt posts to the turn route and reloads", async () => {
  await withFetch(async (url,) =>
    url.includes("/turns/",)
      ? Response.json({ ok: true, },)
      : Response.json({ items: [], },), async (calls,) => {
    const state = createAdminHarnessQueue();
    state.rows = [{ ...queued("qf-int-1",), status: "running", },];
    await state.interrupt("qf-int-1",);
    expect(calls.map((call,) => call.url),).toEqual([
      "/api/v1/harness/queue/turns/qf-int-1/interrupt",
      "/api/v1/harness/queue?limit=200",
    ],);

    expect(state.message,).toBe("Turn interrupted.",);
    expect(state.actingId,).toBe(null,);
  },);
});

test("interrupt refuses a queued turn without a request and keeps 404 visible", async () => {
  await withFetch(async () => {
    throw new Error("should not be called",);
  }, async (calls,) => {
    const state = createAdminHarnessQueue();
    state.rows = [queued("qf-int-queued",),];
    await state.interrupt("qf-int-queued",);
    expect(calls,).toEqual([],);
  },);

  await withFetch(async () => {
    throw Object.assign(new Error("Not Found",), {
      status: 404,
      body: { message: 'Queue turn "qf-int-gone" not found', },
    },);
  }, async (calls,) => {
    const state = createAdminHarnessQueue();
    state.rows = [{ ...queued("qf-int-gone",), status: "running", },];
    await state.interrupt("qf-int-gone",);
    expect(calls,).toHaveLength(1,);
    expect(state.error,).toBe('Queue turn "qf-int-gone" not found',);
    expect(state.actingId,).toBe(null,);
  },);
});

test("interrupt maps 403 to the neutral permission message", async () => {
  await withFetch(async () => {
    throw Object.assign(new Error("Forbidden",), { status: 403, },);
  }, async (calls,) => {
    const state = createAdminHarnessQueue();
    state.rows = [{ ...queued("qf-int-forbidden",), status: "running", },];
    await state.interrupt("qf-int-forbidden",);
    expect(calls,).toHaveLength(1,);
    expect(state.error,).toBe("You do not have permission to use the harness queue.",);
  },);
});

test("the error helper keeps its status vocabulary", () => {
  expect(harnessQueueErrorMessage({ status: 403, }, "harnessQueue.loadFailed",),).toBe(
    "You do not have permission to use the harness queue.",
  );

  expect(harnessQueueErrorMessage(new Error("Unauthorized",), "harnessQueue.loadFailed",),).toBe(
    "Your session is not authorized for the harness queue.",
  );

  expect(harnessQueueErrorMessage(new Error("down",), "harnessQueue.loadFailed",),).toBe(
    "Failed to load harness turns.",
  );
});

test("the component is registered globally for the panel partial", () => {
  expect((globalThis as unknown as Record<string, unknown>).adminHarnessQueue,).toBe(
    createAdminHarnessQueue,
  );
});

/** Minimal EventSource stand-in: one instance per connect, named frames. */
class StubEventSource {
  static instances: StubEventSource[] = [];
  static readonly CLOSED = 2;
  readyState = 0;
  readonly handlers = new Map<string, ((event: Event,) => void)[]>();
  constructor(readonly url: string,) {
    StubEventSource.instances.push(this,);
  }
  addEventListener(type: string, handler: (event: Event,) => void,): void {
    const list = this.handlers.get(type,) ?? [];
    list.push(handler,);
    this.handlers.set(type, list,);
  }
  emit(type: string, data: unknown,): void {
    this.emitRaw(type, JSON.stringify(data,),);
  }
  emitRaw(type: string, data: string,): void {
    for (const handler of this.handlers.get(type,) ?? []) {
      handler(new MessageEvent(type, { data, },),);
    }
  }
  close(): void {
    this.readyState = StubEventSource.CLOSED;
  }
}

/** Install a per-test EventSource stub and always restore the original. */
async function withEventSource<T,>(body: () => Promise<T> | T,): Promise<T> {
  const globals = globalThis as { EventSource?: typeof EventSource };
  const original = globals.EventSource;
  StubEventSource.instances = [];
  globals.EventSource = StubEventSource as unknown as typeof EventSource;
  try {
    return await body();
  } finally {
    globals.EventSource = original;
  }
}

test("the panel opens one stream on init and closes it on teardown", async () => {
  await withEventSource(async () =>
    withFetch(async () => Response.json({ items: [], },), async () => {
      const state = createAdminHarnessQueue();
      await state.init();
      await state.init();
      expect(StubEventSource.instances,).toHaveLength(1,);
      expect(StubEventSource.instances[0]!.url,).toBe("/api/v1/harness/stream",);
      state.destroy();
      expect(StubEventSource.instances[0]!.readyState,).toBe(StubEventSource.CLOSED,);
      expect(state._harnessStream,).toBe(null,);
      expect(state.liveFrame,).toBe("",);
    },)
  );
});

test("a frame summary shows run/job state without raw payloads", async () => {
  await withEventSource(async () =>
    withFetch(async () => Response.json({ items: [], },), async (calls,) => {
      const state = createAdminHarnessQueue();
      await state.init();
      const source = StubEventSource.instances[0]!;
      const baseline = calls.length;
      source.emit("jobs", {
        items: [
          { id: "p1", profile: "omp", tool: null, arrival: 1, },
          { id: "p2", profile: "codex", tool: "write", arrival: 2, },
        ],
      },);

      expect(state.liveFrame,).toBe("Live: 2 pending asks",);
      expect(calls.length,).toBe(baseline,);
      source.emit("run", {
        runId: "r1",
        result: "ok",
        profile: "omp",
        task: "secret prompt",
      },);

      expect(state.liveFrame,).toBe("Live: omp · ok",);
      expect(state.liveFrame.includes("secret prompt",),).toBe(false,);
      state.destroy();
    },)
  );
});

test("a terminal run frame reloads the queue; jobs and malformed frames do not", async () => {
  await withEventSource(async () =>
    withFetch(async () => Response.json({ items: [], },), async (calls,) => {
      const state = createAdminHarnessQueue();
      await state.init();
      const source = StubEventSource.instances[0]!;
      const baseline = calls.length;
      source.emit("jobs", { items: [], },);
      expect(state.liveFrame,).toBe("Live: 0 pending asks",);
      source.emitRaw("run", "{not json",);
      source.emit("run", { runId: 1, result: "ok", },);
      expect(state.liveFrame,).toBe("Live: 0 pending asks",);
      expect(calls.length,).toBe(baseline,);
      source.emit("run", { runId: "r2", result: "error", profile: null, },);
      expect(state.liveFrame,).toBe("Live: — · error",);
      expect(calls.length,).toBe(baseline + 1,);
      state.destroy();
    },)
  );
});

test("a manual refresh reloads the queue from the read route", async () => {
  let turn = 0;
  await withFetch(async (url,) =>
    url === "/api/v1/admin/generation/pause"
      ? Response.json({ paused: false, key: "generation_paused", updatedAt: null, },)
      : Response.json({ items: [queued(`qf-refresh-${++turn}`,),], },), async (calls,) => {
    const state = createAdminHarnessQueue();
    await state.init();
    expect(state.rows.map((row,) => row.id),).toEqual(["qf-refresh-1",],);
    await state.load();
    expect(calls.length,).toBe(3,);
    expect(state.rows.map((row,) => row.id),).toEqual(["qf-refresh-2",],);
    expect(state.error,).toBe("",);
    expect(state.loading,).toBe(false,);
  },);
});

test("a refresh is inert while a load is in flight", async () => {
  let resolveResponse!: (value: Response,) => void;
  await withFetch(async () =>
    new Promise<Response>((resolve,) => {
      resolveResponse = resolve;
    },), async (calls,) => {
    const state = createAdminHarnessQueue();
    const pending = state.load();
    expect(state.loading,).toBe(true,);
    await state.load();
    expect(calls.length,).toBe(1,);
    resolveResponse(Response.json({ items: [], },),);
    await pending;
    expect(state.loading,).toBe(false,);
  },);
});

test("a failed refresh keeps the last rows and message", async () => {
  let fail = false;
  await withFetch(async () => {
    if (fail) { throw new Error("offline",); }
    return Response.json({ items: [queued("qf-keep-1",),], },);
  }, async () => {
    const state = createAdminHarnessQueue();
    await state.init();
    state.message = "Turn enqueued.";
    fail = true;
    await state.load();
    expect(state.rows.map((row,) => row.id),).toEqual(["qf-keep-1",],);
    expect(state.message,).toBe("Turn enqueued.",);
    expect(state.error,).toBe("Failed to load harness turns.",);
    expect(state.loading,).toBe(false,);
  },);
});

test("enqueue sends filled optional fields through the POST body", async () => {
  await withFetch(async (url,) =>
    url.includes("/harness/queue?",)
      ? Response.json({ items: [], },)
      : Response.json({ batchId: "batch-qf-opt", turnIds: ["qf-opt",], },), async (calls,) => {
    const state = createAdminHarnessQueue();
    state.profile = "omp";
    state.prompt = " hi ";
    state.chatId = "chat";
    state.actorId = "actor";
    state.model = " zai/flash ";
    state.priority = " 2 ";
    state.deadline = "2026-12-05T10:00:00Z";
    state.worktreeRef = " queue-optional ";
    await state.enqueue();
    expect(calls[0]!.url,).toBe("/api/v1/harness/queue",);
    expect(JSON.parse(String(calls[0]!.opts?.body,),),).toEqual({
      turns: [{
        profile: "omp",
        prompt: "hi",
        chatId: "chat",
        actorId: "actor",
        model: "zai/flash",
        priority: 2,
        deadline: "2026-12-05T10:00:00.000Z",
        worktreeRef: "queue-optional",
      },],
    },);

    expect(state.submitting,).toBe(false,);
  },);
});

test("enqueue omits blank optionals and blocks invalid ones before a request", async () => {
  const required = { profile: "omp", prompt: "hi", chatId: "chat", actorId: "actor", };
  const blank = () => ({
    ...required,
    turnKey: "",
    model: " ",
    priority: "",
    deadline: "",
    worktreeRef: "",
    batchId: "",
  });

  await withFetch(async (url,) =>
    url.includes("/harness/queue?",)
      ? Response.json({ items: [], },)
      : Response.json({ batchId: "batch-qf-blank", turnIds: ["qf-blank",], },), async (calls,) => {
    const state = createAdminHarnessQueue();
    Object.assign(state, blank(),);
    await state.enqueue();
    expect(JSON.parse(String(calls[0]!.opts?.body,),),).toEqual({
      turns: [required,],
    },);
  },);

  for (const invalid of [{ priority: "NaN", }, { deadline: "2026-12-05", },]) {
    await withFetch(async () => {
      throw new Error("should not POST",);
    }, async (calls,) => {
      const state = createAdminHarnessQueue();
      Object.assign(state, blank(), invalid,);
      await state.enqueue();
      expect(calls,).toEqual([],);
      expect(state.error,).toBe("Priority must be a number and deadline an ISO date-time.",);
      expect(state.submitting,).toBe(false,);
    },);
  }
});

test("gap: queue row + formatters cover new exports", () => {
  const base = {
    id: "gap-1",
    batchId: "batch-gap",
    profile: "omp",
    prompt: "hi",
    chatId: "chat",
    actorId: "actor",
    createdAt: "2026-12-07T00:00:00.000Z",
    priority: 7,
  };

  const queuedRow = toHarnessQueueRow({ ...base, status: "queued", },);
  expect(queuedRow.priority,).toBe(7,);
  expect(queuedRow.details,).toBe("",);
  expect(formatHarnessQueueDetails(queuedRow,),).toBe("",);
  const completed = toHarnessQueueRow({
    ...base,
    status: "completed",
    startedAt: "2026-12-07T00:00:01.000Z",
    finishedAt: "2026-12-07T00:00:02.000Z",
    resultMessageId: "msg-1",
  },);

  expect(completed.resultMessageId,).toBe("msg-1",);
  expect(formatHarnessQueueDetails(completed,),).toContain("msg-1",);
  expect(formatSharedAdmission(undefined,),).toBe("",);
  expect(formatSharedAdmission({ shared: { inUse: 1, ceiling: null, }, byProfile: [], },),).toContain("disabled",);
  expect(formatSharedAdmission({ shared: { inUse: 1, ceiling: 4, }, byProfile: [], },),).toContain("1",);
  expect(formatProfileOccupancy(undefined,),).toBe("",);
  expect(formatProfileOccupancy({ shared: { inUse: 0, ceiling: 4, }, byProfile: [], },),).toBe("",);
  expect(formatProfileOccupancy({
    shared: { inUse: 1, ceiling: 4, },
    byProfile: [{ profile: "omp", queued: 1, running: 0, },],
  },),).toContain("omp",);
});

test("gap: stream frame helpers cover new exports", () => {
  const run = parseStreamFrameDirect("run", JSON.stringify({ runId: "r1", result: "ok", profile: "omp", },),);
  expect(run,).toEqual({ kind: "run", result: "ok", profile: "omp", },);
  const jobs = parseStreamFrameDirect("jobs", JSON.stringify({ items: [{}, {},], },),);
  expect(jobs,).toEqual({ kind: "jobs", count: 2, },);
  expect(parseStreamFrameDirect("run", "{}",),).toBeNull();
  expect(parseStreamFrameDirect("jobs", "{}",),).toBeNull();
  expect(parseStreamFrameDirect("run", JSON.stringify({ runId: "r1", result: "ok", },),),).toEqual({
    kind: "run",
    result: "ok",
    profile: null,
  },);

  expect(formatStreamFrameDirect({ kind: "jobs", count: 2, },),).toContain("2",);
  expect(formatStreamFrameDirect({ kind: "run", result: "ok", profile: null, },),).toContain("ok",);
  const host = { liveFrame: "old", _harnessStream: null, load: async () => {}, };
  connectStreamDirect(host as never,);
  disconnectStreamDirect(host as never,);
  expect(host.liveFrame,).toBe("",);
});
