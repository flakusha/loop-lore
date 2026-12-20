// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route tests for the admin per-harness usage aggregate.
 *
 * Resource contract: one in-memory migrated DB per test, fresh user/actor/chat
 * fixture rows, and the process-shared admin-settings store seeded and reset
 * around each test. No ports, no sleeps, no runtime composition.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { Elysia, } from "elysia";
import type { HarnessAcpConfig, } from "../../config/schema/harness";
import { initHarnessAdminSettings, resetHarnessAdminSettings, } from "../../integrations/harness/admin-settings";
import { resetHarnessRuntime, } from "../../integrations/harness/runtime";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertHarnessQueueTurns, insertHarnessRuns, } from "../../test-utils/insert-helpers";
import { aggregateHarnessUsage, harnessUsageAggregateRoutes, } from "./usage-aggregate";

let fixture: TestDb;
let userId: string;
let actorId: string;
let chatId: string;
let counter = 0;

const LOCAL = "inst-local";
const OTHER = "inst-other";

function seedConfig(): void {
  const config: HarnessAcpConfig = {
    enabled: true,
    profiles: [
      {
        name: "codex-prof",
        command: ["codex",],
        harness: "codex",
        fs: false,
        tiers: { fast: { model: "zai/flash", capabilities: ["tools",], }, },
      },
      {
        name: "legacy-prof",
        command: ["omp",],
        fs: false,
        tiers: { fast: { model: "zai/flash", capabilities: ["tools",], }, },
      },
    ],
  };

  initHarnessAdminSettings(config,);
}

function app(role: string | null, instanceSlug: string | null = LOCAL,): Elysia {
  const built = new Elysia({},)
    .derive(() => ({ userId: "u1", userRole: role, }))
    .use(harnessUsageAggregateRoutes({ database: fixture.db, instanceSlug, },),);

  return built as unknown as Elysia;
}

function hit(role: string | null, instanceSlug: string | null = LOCAL,): Promise<Response> {
  return app(role, instanceSlug,).handle(new Request("http://localhost/api/v1/harness/usage/aggregate",),);
}

async function insertRun(id: string, opts: {
  profile: string;
  flavor: string | null;
  status?: string;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  latencyMs: number;
  turnId: string;
  sessionId: string;
  startedAt: string;
  instanceId?: string;
},): Promise<void> {
  await insertHarnessRuns(fixture.db, "task", "harness", opts.startedAt, {
    id,
    status: opts.status ?? "ok",
    profile: opts.profile,
    flavor: opts.flavor,
    tokens_in: opts.tokensIn,
    tokens_out: opts.tokensOut,
    cost_usd: opts.costUsd,
    latency_ms: opts.latencyMs,
    turn_id: opts.turnId,
    acp_session_id: opts.sessionId,
    instance_id: opts.instanceId ?? LOCAL,
  },);
}

async function seedRows(): Promise<void> {
  // Mixed NULL + persisted flavor for the same profile/flavor merge into one row.
  await insertRun("r1", {
    profile: "codex-prof",
    flavor: null,
    tokensIn: 10,
    tokensOut: 5,
    costUsd: 0.01,
    latencyMs: 100,
    turnId: "t1",
    sessionId: "s1",
    startedAt: "2026-01-01T00:00:00.000Z",
  },);

  await insertRun("r2", {
    profile: "codex-prof",
    flavor: "codex",
    status: "error",
    tokensIn: 20,
    tokensOut: 10,
    costUsd: 0.02,
    latencyMs: 200,
    turnId: "t2",
    sessionId: "s1",
    startedAt: "2026-01-02T00:00:00.000Z",
  },);

  await insertRun("r3", {
    profile: "codex-prof",
    flavor: "claude-code",
    tokensIn: 5,
    tokensOut: 0,
    costUsd: 0.005,
    latencyMs: 50,
    turnId: "t3",
    sessionId: "s2",
    startedAt: "2026-01-03T00:00:00.000Z",
  },);

  await insertRun("r4", {
    profile: "legacy-prof",
    flavor: null,
    tokensIn: 1,
    tokensOut: 1,
    costUsd: 0.001,
    latencyMs: 10,
    turnId: "t4",
    sessionId: "s3",
    startedAt: "2026-01-04T00:00:00.000Z",
  },);

  // Removed from config: the persisted flavor still attributes the history.
  await insertRun("r5", {
    profile: "removed-prof",
    flavor: "codex",
    tokensIn: 7,
    tokensOut: 3,
    costUsd: 0.007,
    latencyMs: 70,
    turnId: "t5",
    sessionId: "s4",
    startedAt: "2026-01-05T00:00:00.000Z",
  },);

  await insertRun("r-other", {
    profile: "codex-prof",
    flavor: "codex",
    tokensIn: 999,
    tokensOut: 999,
    costUsd: 99,
    latencyMs: 999,
    turnId: "t-other",
    sessionId: "s-other",
    startedAt: "2026-01-06T00:00:00.000Z",
    instanceId: OTHER,
  },);

  const enqueue = (id: string, profile: string, ownerSlug: string, createdAt: string, startedAt: string,) =>
    insertHarnessQueueTurns(fixture.db, `batch-${id}`, profile, "prompt", chatId, actorId, userId, {
      id,
      owner_slug: ownerSlug,
      created_at: createdAt,
      started_at: startedAt,
    },);

  await enqueue("q1", "codex-prof", LOCAL, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:05.000Z",);
  await enqueue("q2", "legacy-prof", LOCAL, "2026-01-04T00:00:00.000Z", "2026-01-04T00:00:02.000Z",);
  await enqueue("q-other", "codex-prof", OTHER, "2026-01-01T00:00:00.000Z", "2026-01-01T00:10:00.000Z",);
}

beforeEach(async () => {
  const tag = `agg${++counter}`;
  fixture = await createTestDb();
  resetHarnessRuntime();
  resetHarnessAdminSettings();
  seedConfig();
  userId = `user-agg-${tag}`;
  actorId = `actor-agg-${tag}`;
  chatId = `chat-agg-${tag}`;

  await fixture.db.insertInto("users",).values({
    id: userId,
    username: `agg-${tag}`,
    display_name: "Agg",
    role: "solo",
    status: "active",
    settings: "{}",
  },).execute();

  await insertActors(fixture.db, "Alice", {
    id: actorId,
    actor_type: "character",
    owner_id: userId,
    agent_type: "ai",
    settings: "{}",
    import_spec: "raw",
    data_source_format: "json",
    data_raw: null,
  } as never,);

  await fixture.db.insertInto("chats",).values({
    id: chatId,
    name: "Agg",
    type: "direct",
    mode: "direct",
    created_by: userId,
    max_turns: null,
  } as never,).execute();
},);

afterEach(async () => {
  resetHarnessRuntime();
  resetHarnessAdminSettings();
  await destroyTestDb(fixture,);
},);

describe("harnessUsageAggregateRoutes", () => {
  it("denies non-admin and unauthenticated callers", async () => {
    expect((await hit("member",)).status,).toBe(403,);
    expect((await hit(null,)).status,).toBe(403,);
  });

  it("answers without a composed runtime and reads 503 when the local slug is unavailable", async () => {
    const ok = await hit("admin",);
    expect(ok.status,).toBe(200,);
    const empty = await ok.json() as { items: unknown[] };
    expect(empty.items,).toEqual([],);

    const unavailable = await hit("admin", null,);
    expect(unavailable.status,).toBe(503,);
  });

  it("aggregates mixed NULL/persisted flavors, queue waits, and excludes peer instances", async () => {
    await seedRows();

    const res = await hit("admin",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { items: Array<Record<string, unknown>> };

    expect(body.items,).toEqual([
      {
        profile: "codex-prof",
        flavor: "claude-code",
        runs: 1,
        turns: 1,
        sessions: 1,
        tokensIn: 5,
        tokensOut: 0,
        costUsd: 0.005,
        wallTimeMs: 50,
        queueWaitMs: 0,
        errors: 0,
        lastUsedAt: "2026-01-03T00:00:00.000Z",
      },
      {
        profile: "codex-prof",
        flavor: "codex",
        runs: 2,
        turns: 2,
        sessions: 1,
        tokensIn: 30,
        tokensOut: 15,
        costUsd: 0.03,
        wallTimeMs: 300,
        queueWaitMs: 5000,
        errors: 1,
        lastUsedAt: "2026-01-02T00:00:00.000Z",
      },
      {
        profile: "removed-prof",
        flavor: "codex",
        runs: 1,
        turns: 1,
        sessions: 1,
        tokensIn: 7,
        tokensOut: 3,
        costUsd: 0.007,
        wallTimeMs: 70,
        queueWaitMs: 0,
        errors: 0,
        lastUsedAt: "2026-01-05T00:00:00.000Z",
      },
      {
        profile: "legacy-prof",
        flavor: "omp",
        runs: 1,
        turns: 1,
        sessions: 1,
        tokensIn: 1,
        tokensOut: 1,
        costUsd: 0.001,
        wallTimeMs: 10,
        queueWaitMs: 2000,
        errors: 0,
        lastUsedAt: "2026-01-04T00:00:02.000Z",
      },
    ],);
  });

  it("falls back to the default flavor when no profile maps one", async () => {
    resetHarnessAdminSettings();
    initHarnessAdminSettings({ enabled: true, profiles: [], },);
    await insertRun("r-fallback", {
      profile: "ghost-prof",
      flavor: null,
      tokensIn: 1,
      tokensOut: 2,
      costUsd: 0.001,
      latencyMs: 10,
      turnId: "t-fallback",
      sessionId: "s-fallback",
      startedAt: "2026-02-01T00:00:00.000Z",
    },);

    const rows = await aggregateHarnessUsage(fixture.db, LOCAL,);
    expect(rows,).toEqual([
      expect.objectContaining({ profile: "ghost-prof", flavor: "omp", runs: 1, },),
    ],);
  });
});
