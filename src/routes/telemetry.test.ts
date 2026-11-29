/**
 * Tests for telemetry routes (event ingestion + admin analytics).
 *
 * Updated for BUG-telemetry-errors-leaks-raw-event-data:
 *   - TelemetryEventBody has no sessionId/userId/chatId — those come from
 *     the request context (`ctx.sessionId` / `ctx.userId`).
 *   - Server-derived inserts use `source: "server"` to satisfy the
 *     `source = 'server'` filter on analytics endpoints.
 *   - The body schema has `additionalProperties: false`, but TypeBox strips
 *     unknown keys rather than rejecting them. The security invariant is
 *     enforced at the route layer: `ctx.body.sessionId` etc. is NEVER
 *     read; sessionId/userId come from the auth context only.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { DB, } from "../db/schema";
import { createRateLimiter, } from "../middleware/rate-limit";
import { hashId, record, } from "../telemetry/service";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertUsers, } from "../test-utils/insert-helpers";
import { telemetryRoutes, } from "./telemetry";

// Bun's mock.module is process-global and cannot be unmocked: under
// `bun run` an earlier file (e.g.
// generate-route/__tests__/abort.test.ts) may have replaced
// ../telemetry/service with a capture stub whose record has the SAME arity
// but never writes. Behavior probe: write a row through a scratch DB and
// skip unless the row lands (pristine-module guard; see
// generation/providers/registry.test.ts).
const telemetryPristine = await (async () => {
  const probe = await createTestDb();
  try {
    await record(probe.db, { eventType: "__probe__", data: {}, },);
    const rows = await probe.db.selectFrom("telemetry_events",).select("id",).limit(1,).execute();
    return rows.length === 1;
  } catch {
    return false;
  } finally {
    probe.sqlite.close();
  }
})();

const describeReal = telemetryPristine ? describe : describe.skip;

/**
 * @param db
 * @param userId
 * @param userRole
 * @param opts
 */
function makeApp(
  db: Kysely<DB>,
  userId?: string,
  userRole?: string,
  opts: {
    eventRateLimiter?: ReturnType<typeof createRateLimiter>;
  } = {},
) {
  const app = new Elysia({ name: "test-telemetry", },);
  if (userId) {
    app.derive(() => ({ userId, userRole, sessionId: `sess-${userId}`, }));
  }

  return app.use(
    telemetryRoutes({
      database: db,
      eventRateLimiter: opts.eventRateLimiter,
    },),
  );
}

interface EventBody {
  ok?: boolean;
  dropped?: string;
  error?: string;
  purged?: boolean | number;
  total?: number;
  distinct_sessions?: number;
  distinct_users?: number;
}

describeReal("telemetry routes — enabled", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "admin", "Admin", { id: "admin" as never, },);
    await insertUsers(db, "user1", "User One", { id: "user1" as never, },);
    await insertUsers(db, "user2", "User Two", { id: "user2" as never, },);
  },);

  afterAll(() => sqlite.close());

  test("POST /telemetry/event records a row when enabled", async () => {
    const res = await makeApp(db, "user1", "user",).handle(
      new Request("http://localhost/api/telemetry/event", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          type: "frontend.page_view",
          data: { path: "/home", referrer: "https://example.test", },
        },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as EventBody;
    expect(body.ok,).toBe(true,);
    expect(body.dropped,).toBeUndefined();

    const rows = await db
      .selectFrom("telemetry_events",)
      .select(["event_type", "session_id", "user_id", "chat_id", "source", "event_data",],)
      .where("event_type", "=", "frontend.page_view",)
      .execute();

    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.session_id,).toBe(hashId("sess-user1",),);
    expect(rows[0]?.user_id,).toBe(hashId("user1",),);
    expect(rows[0]?.chat_id,).toBeNull();
    expect(rows[0]?.source,).toBe("frontend",);
    expect(rows[0]?.event_data,).toBe(JSON.stringify({ path: "/home", referrer: "https://example.test", },),);
  });

  test("POST with typed generation.started data serializes event_data JSON", async () => {
    const res = await makeApp(db, "user2", "user",).handle(
      new Request("http://localhost/api/telemetry/event", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          type: "generation.started",
          data: { provider: "openai", model: "gpt-4o", },
        },),
      },),
    );

    expect(res.status,).toBe(200,);

    const row = await db
      .selectFrom("telemetry_events",)
      .select(["event_data", "user_id",],)
      .where("event_type", "=", "generation.started",)
      .executeTakeFirst();

    expect(row?.user_id,).toBe(hashId("user2",),);
    expect(JSON.parse(row?.event_data ?? "{}",),).toEqual({ provider: "openai", model: "gpt-4o", },);
  });

  test("POST sessionId/userId in body are silently ignored (server-derived wins)", async () => {
    // TypeBox strips unknown body keys rather than rejecting them, so the
    // request succeeds with 200. The security invariant is enforced at the
    // route layer: `ctx.body.sessionId` is NEVER read; sessionId comes from
    // the auth context (`ctx.sessionId`).
    const res = await makeApp(db, "user1", "user",).handle(
      new Request("http://localhost/api/telemetry/event", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({
          type: "frontend.page_view",
          sessionId: "attacker-spoofed-id",
          userId: "attacker-user-id",
          chatId: "attacker-chat-id",
          data: { path: "/x", },
        },),
      },),
    );

    expect(res.status,).toBe(200,);
    const row = await db
      .selectFrom("telemetry_events",)
      .select(["session_id", "user_id",],)
      .where("event_type", "=", "frontend.page_view",)
      .orderBy("created_at", "desc",)
      .limit(1,)
      .executeTakeFirst();

    expect(row?.session_id,).toBe(hashId("sess-user1",),);
    expect(row?.user_id,).toBe(hashId("user1",),);
  });

  test("POST without a type fails schema validation", async () => {
    const res = await makeApp(db, "user1", "user",).handle(
      new Request("http://localhost/api/telemetry/event", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ data: { path: "/x", }, },),
      },),
    );

    expect(res.status,).toBe(422,);
  });

  test("POST with unknown event_type fails schema validation", async () => {
    const res = await makeApp(db, "user1", "user",).handle(
      new Request("http://localhost/api/telemetry/event", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ type: "totally.unknown.type", data: {}, },),
      },),
    );

    expect(res.status,).toBe(422,);
  });

  test("GET analytics/summary returns counts for admin (server-only)", async () => {
    await db.deleteFrom("telemetry_events",).execute();
    await db
      .insertInto("telemetry_events",)
      .values([
        {
          id: "t1",
          event_type: "frontend.page_view",
          source: "server",
          session_id: "s1",
          user_id: "user1",
          event_data: "{}",
          created_at: new Date().toISOString(),
        },
        {
          id: "t2",
          event_type: "frontend.click",
          source: "server",
          session_id: "s1",
          user_id: "user1",
          event_data: "{}",
          created_at: new Date().toISOString(),
        },
        {
          id: "t3",
          event_type: "frontend.page_view",
          source: "server",
          session_id: "s2",
          user_id: "user2",
          event_data: "{}",
          created_at: new Date().toISOString(),
        },
        {
          // Frontend-sourced events MUST NOT count toward server totals.
          id: "t4",
          event_type: "frontend.page_view",
          source: "frontend",
          session_id: "s3",
          user_id: "user2",
          event_data: "{}",
          created_at: new Date().toISOString(),
        },
      ],)
      .execute();

    const res = await makeApp(db, "admin", "admin",).handle(
      new Request("http://localhost/api/telemetry/analytics/summary",),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as EventBody;
    expect(body.total,).toBe(3,);
    expect(body.distinct_sessions,).toBe(2,);
    expect(body.distinct_users,).toBe(2,);
  });

  test("GET analytics/models requires admin", async () => {
    const res = await makeApp(db, "user1", "user",).handle(
      new Request("http://localhost/api/telemetry/analytics/models",),
    );

    expect(res.status,).toBe(403,);
  });

  test("GET analytics/models groups generation event types", async () => {
    await db.deleteFrom("telemetry_events",).execute();
    await db
      .insertInto("telemetry_events",)
      .values([
        {
          id: "m1",
          event_type: "generation.started",
          source: "server",
          session_id: "s1",
          event_data: "{}",
          created_at: new Date().toISOString(),
        },
        {
          id: "m2",
          event_type: "generation.started",
          source: "server",
          session_id: "s1",
          event_data: "{}",
          created_at: new Date().toISOString(),
        },
        {
          id: "m3",
          event_type: "generation.failed",
          source: "server",
          session_id: "s2",
          event_data: "{}",
          created_at: new Date().toISOString(),
        },
        {
          id: "m4",
          event_type: "frontend.click",
          source: "server",
          session_id: "s3",
          event_data: "{}",
          created_at: new Date().toISOString(),
        },
      ],)
      .execute();

    const res = await makeApp(db, "admin", "admin",).handle(
      new Request("http://localhost/api/telemetry/analytics/models",),
    );

    expect(res.status,).toBe(200,);
    const rows = await res.json() as { event_type: string; count: number }[];
    const started = rows.find((r,) => r.event_type === "generation.started");
    const failed = rows.find((r,) => r.event_type === "generation.failed");
    expect(started?.count,).toBe(2,);
    expect(failed?.count,).toBe(1,);
    expect(rows.find((r,) => r.event_type === "frontend.click"),).toBeUndefined();
  });

  test("GET analytics/errors returns narrow projection (no event_data, no user_id)", async () => {
    await db.deleteFrom("telemetry_events",).execute();
    await db.insertInto("telemetry_events",).values({
      id: "err-1",
      event_type: "generation.failed",
      source: "server",
      session_id: "s1",
      user_id: "user-victim",
      chat_id: "chat-secret",
      event_data: JSON.stringify({
        error: "leak-test-secret-prompt-fragment-about-user-and-pii",
        stackTrace: "long-stack-…",
      },),
      created_at: new Date().toISOString(),
    },).execute();

    const res = await makeApp(db, "admin", "admin",).handle(
      new Request("http://localhost/api/telemetry/analytics/errors",),
    );

    expect(res.status,).toBe(200,);
    const rows = await res.json() as Array<Record<string, unknown>>;
    expect(rows.length,).toBeGreaterThanOrEqual(1,);
    for (const row of rows) {
      expect(row["event_data"],).toBeUndefined();
      expect(row["user_id"],).toBeUndefined();
      expect(row["chat_id"],).toBeUndefined();
      expect(row["session_id"],).toBeUndefined();
      expect(Object.keys(row,).sort(),).toEqual(["created_at", "event_type", "occurrences", "source",],);
      expect(row["occurrences"],).toBe(1,);
      expect(row["source"],).toBe("server",);
      expect(String(row["event_type"] ?? "",),).toContain("failed",);
    }

    const bodyText = JSON.stringify(rows,);
    expect(bodyText.includes("leak-test-secret",),).toBe(false,);
    expect(bodyText.includes("user-victim",),).toBe(false,);
    expect(bodyText.includes("chat-secret",),).toBe(false,);
  });

  test("GET analytics/daily groups events and distinct active users by date", async () => {
    await db.deleteFrom("telemetry_events",).execute();
    const createdAt = new Date().toISOString();
    await db.insertInto("telemetry_events",).values([
      {
        id: "d1",
        event_type: "generation.started",
        source: "server",
        user_id: "user1",
        event_data: "{}",
        created_at: createdAt,
      },
      {
        id: "d2",
        event_type: "generation.completed",
        source: "server",
        user_id: "user1",
        event_data: "{}",
        created_at: createdAt,
      },
      {
        id: "d3",
        event_type: "generation.completed",
        source: "server",
        user_id: "user2",
        event_data: "{}",
        created_at: createdAt,
      },
      {
        id: "d4",
        event_type: "generation.completed",
        source: "frontend",
        user_id: "user3",
        event_data: "{}",
        created_at: createdAt,
      },
    ],).execute();

    const res = await makeApp(db, "admin", "admin",).handle(
      new Request("http://localhost/api/telemetry/analytics/daily?limit=2",),
    );

    expect(res.status,).toBe(200,);
    const rows = await res.json() as { date: string; count: number; active_users: number }[];
    expect(rows,).toHaveLength(1,);
    expect(rows[0]?.date,).toBeDefined();
    expect(rows[0]?.count,).toBe(3,);
    expect(rows[0]?.active_users,).toBe(2,);
  });

  test("GET analytics/daily requires admin", async () => {
    const res = await makeApp(db, "user1", "user",).handle(
      new Request("http://localhost/api/telemetry/analytics/daily",),
    );

    expect(res.status,).toBe(403,);
  });

  test("DELETE analytics/purge requires admin", async () => {
    const res = await makeApp(db, "user1", "user",).handle(
      new Request("http://localhost/api/telemetry/analytics/purge", { method: "DELETE", },),
    );

    expect(res.status,).toBe(403,);
  });

  test("DELETE analytics/purge removes events older than retention", async () => {
    await db.deleteFrom("telemetry_events",).execute();
    const oldCutoff = new Date(Date.now() - 120 * 86_400_000,).toISOString();
    await db
      .insertInto("telemetry_events",)
      .values([
        {
          id: "old-1",
          event_type: "frontend.click",
          source: "server",
          session_id: "s-old",
          event_data: "{}",
          created_at: oldCutoff,
        },
        {
          id: "fresh-1",
          event_type: "frontend.click",
          source: "server",
          session_id: "s-new",
          event_data: "{}",
          created_at: new Date().toISOString(),
        },
      ],)
      .execute();

    // BUG-telemetry-purge-unbounded-days: must include ?confirm=PURGE
    const res = await makeApp(db, "admin", "admin",).handle(
      new Request("http://localhost/api/telemetry/analytics/purge?days=30&confirm=PURGE", { method: "DELETE", },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as EventBody & { count?: number };
    expect(body.purged,).toBe(true,);
    expect(typeof body.count,).toBe("number",);

    const oldRow = await db
      .selectFrom("telemetry_events",)
      .select("id",)
      .where("id", "=", "old-1",)
      .executeTakeFirst();

    expect(oldRow,).toBeUndefined();

    const freshRow = await db
      .selectFrom("telemetry_events",)
      .select("id",)
      .where("id", "=", "fresh-1",)
      .executeTakeFirst();

    expect(freshRow,).toBeDefined();
  });

  test("DELETE analytics/purge rejects days=0 with 400", async () => {
    const res = await makeApp(db, "admin", "admin",).handle(
      new Request("http://localhost/api/telemetry/analytics/purge?days=0&confirm=PURGE", { method: "DELETE", },),
    );

    expect(res.status,).toBe(400,);
  });

  test("DELETE analytics/purge rejects days > 365 with 400", async () => {
    const res = await makeApp(db, "admin", "admin",).handle(
      new Request("http://localhost/api/telemetry/analytics/purge?days=400&confirm=PURGE", { method: "DELETE", },),
    );

    expect(res.status,).toBe(400,);
  });

  test("DELETE analytics/purge rejects missing confirm token with 400", async () => {
    const res = await makeApp(db, "admin", "admin",).handle(
      new Request("http://localhost/api/telemetry/analytics/purge?days=30", { method: "DELETE", },),
    );

    expect(res.status,).toBe(400,);
  });

  test("POST /telemetry/event: oversize event payload (~1MB) does not crash", async () => {
    const hugeData = { big: "x".repeat(1_000_000,), };
    const res = await makeApp(db, "user1", "user",).handle(
      new Request("http://localhost/api/telemetry/event", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ type: "frontend.page_view", data: hugeData, },),
      },),
    );

    expect([200, 400, 413, 422,],).toContain(res.status,);
  });

  test("POST /telemetry/event: malformed JSON body returns 4xx", async () => {
    const res = await makeApp(db, "user1", "user",).handle(
      new Request("http://localhost/api/telemetry/event", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: "{this is not valid JSON",
      },),
    );

    expect([400, 422,],).toContain(res.status,);
  });

  test("POST /telemetry/event: missing required 'data' field returns 422", async () => {
    const res = await makeApp(db, "user1", "user",).handle(
      new Request("http://localhost/api/telemetry/event", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ type: "frontend.page_view", },),
      },),
    );

    expect(res.status,).toBe(422,);
  });

  // BUG-harden-telemetry-gate-or-rate-limit-anonymous-post-api-v1-te:
  // anonymous flood must not grow telemetry_events without bound. The
  // per-IP sliding-window gate stops recording past the budget. (Bucket
  // keys collapse to "unknown" in this harness — app.handle() exposes no
  // peer IP and default-deny ignores spoofable headers — so per-key
  // isolation itself is covered by get-client-ip.test.ts and
  // rate-limit.test.ts; this pins the route-level 429 + row-cap contract.)
  test("POST /telemetry/event: burst above the budget returns 429 and stops row growth", async () => {
    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2, },);
    try {
      const app = makeApp(db, "rate-limit-user", "user", {
        eventRateLimiter: limiter,
      },);

      const post = () =>
        app.handle(
          new Request("http://localhost/api/telemetry/event", {
            method: "POST",
            headers: { "content-type": "application/json", },
            body: JSON.stringify({ type: "frontend.page_view", data: { path: "/rl", }, },),
          },),
        );

      const firstStatus = (await post()).status;
      const secondStatus = (await post()).status;
      expect(firstStatus,).toBe(200,);
      expect(secondStatus,).toBe(200,);

      const blocked = await post();
      expect(blocked.status,).toBe(429,);
      expect(blocked.headers.get("retry-after",),).toBeTruthy();
      expect(blocked.headers.get("x-ratelimit-limit",),).toBe("2",);

      // The gate keeps holding — the flood never reaches record().
      expect((await post()).status,).toBe(429,);

      const rows = await db
        .selectFrom("telemetry_events",)
        .select("id",)
        .where("user_id", "=", hashId("rate-limit-user",),)
        .execute();

      expect(rows,).toHaveLength(2,);
    } finally {
      limiter.destroy();
    }
  });
},);

describeReal("GET /telemetry/analytics/llm-usage", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  interface RollupBody {
    rollups?: {
      model: string;
      provider: string;
      calls: number;
      successes: number;
      failures: number;
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      cachedInputTokens: number;
      cacheCreationInputTokens: number;
      tokenEvents: number;
      avgLatencyMs: number;
      latencyEvents: number;
      costStatus: string;
    }[];
    totalGroups?: number;
  }

  /**
   * Seed one server-source generation event with the given payload.
   * @param eventType completed | failed
   * @param data event_data payload
   * @param ageMs how far back from now (defaults to inside the 24h window)
   */
  async function seedGenerationEvent(eventType: string, data: Record<string, unknown>, ageMs = 0,): Promise<void> {
    const createdAt = ageMs === 0
      ? new Date().toISOString()
      : new Date(Date.now() - ageMs,).toISOString();

    await db.insertInto("telemetry_events",).values({
      id: randomUUID() as never,
      event_type: eventType,
      session_id: null,
      user_id: null,
      chat_id: null,
      event_data: JSON.stringify(data,),
      source: "server",
      created_at: createdAt,
    },).execute();
  }

  async function getLlmUsage(query = "",): Promise<Response> {
    return await makeApp(db, "admin", "admin",).handle(
      new Request(`http://localhost/api/telemetry/analytics/llm-usage${query}`,),
    );
  }

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "admin", "Admin", { id: "admin" as never, },);
  },);

  afterAll(() => sqlite.close());

  test("groups server generation events per model x provider with token and latency sums", async () => {
    await seedGenerationEvent("generation.completed", {
      model: "m1",
      provider: "p1",
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
      latencyMs: 100,
    },);

    await seedGenerationEvent("generation.completed", { model: "m1", provider: "p1", latencyMs: 200, },);
    await seedGenerationEvent("generation.failed", { model: "m2", provider: "p2", error: "boom", },);

    const res = await getLlmUsage();
    expect(res.status,).toBe(200,);
    const body = await res.json() as RollupBody;
    const rows = body.rollups ?? [];
    expect(rows.length,).toBe(2,);

    const m1 = rows.find((r,) => r.model === "m1")!;
    expect(m1,).toMatchObject({
      provider: "p1",
      calls: 2,
      successes: 2,
      failures: 0,
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
      tokenEvents: 1,
    },);

    expect(m1.avgLatencyMs,).toBe(150,);
    expect(m1.latencyEvents,).toBe(2,);

    const m2 = rows.find((r,) => r.model === "m2")!;
    expect(m2,).toMatchObject({
      provider: "p2",
      calls: 1,
      successes: 0,
      failures: 1,
      tokenEvents: 0,
      totalTokens: 0,
    },);

    expect(m2.costStatus,).toBe("missing",);
  });

  test("missing usage is not counted as zero (tokenEvents/latencyEvents track reporting)", async () => {
    await seedGenerationEvent("generation.completed", { model: "m3", provider: "p3", latencyMs: 40, },);
    const res = await getLlmUsage();
    const rows = (await res.json() as RollupBody).rollups ?? [];
    const m3 = rows.find((r,) => r.model === "m3")!;
    expect(m3.tokenEvents,).toBe(0,);
    expect(m3.promptTokens,).toBe(0,);
    expect(m3.latencyEvents,).toBe(1,);
    expect(m3.avgLatencyMs,).toBe(40,);
  });

  test("events outside the clamped window are excluded", async () => {
    await seedGenerationEvent(
      "generation.completed",
      { model: "old-model", provider: "p-old", totalTokens: 999, latencyMs: 9, },
      8 * 24 * 60 * 60 * 1000,
    );

    const res = await getLlmUsage();
    const rows = (await res.json() as RollupBody).rollups ?? [];
    expect(rows.find((r,) => r.model === "old-model"),).toBeUndefined();
  });

  test("rejects an invalid since and a window beyond 7d with 400", async () => {
    const bad = await getLlmUsage("?since=nonsense",);
    expect(bad.status,).toBe(400,);

    const tooWide = await getLlmUsage(`?since=${Date.now() - 8 * 24 * 60 * 60 * 1000}`,);
    expect(tooWide.status,).toBe(400,);
  });

  test("non-admin callers are rejected with 403", async () => {
    const res = await makeApp(db, "user1", "user",).handle(
      new Request("http://localhost/api/telemetry/analytics/llm-usage",),
    );

    expect(res.status,).toBe(403,);
  });

  test("response is aggregate-only: no PII fields anywhere on the wire", async () => {
    await seedGenerationEvent("generation.completed", { model: "m4", provider: "p4", totalTokens: 3, latencyMs: 5, },);
    const res = await getLlmUsage();
    const raw = await res.text();
    for (const banned of ["event_data", "user_id", "chat_id", "session_id", "userHash", "chatHash",]) {
      expect(raw,).not.toContain(banned,);
    }
  });

  test("a small fixture reports truncated false and scanned rows", async () => {
    await seedGenerationEvent("generation.completed", {
      model: "m-ok",
      provider: "p-ok",
      totalTokens: 2,
      latencyMs: 3,
    },);

    const res = await getLlmUsage();
    const body = await res.json() as RollupBody & { truncated?: boolean; scanned?: number; droppedEvents?: number };
    expect(body.truncated,).toBe(false,);
    expect(body.droppedEvents,).toBe(0,);
    expect(body.scanned ?? 0,).toBeGreaterThanOrEqual(1,);
  });

  test("a fixture above the group cap reports truncated with a dropped count", async () => {
    // MAX_GROUPS is 100: seed 101 distinct (model, provider) pairs, one
    // event each. Every event past the cap must be counted as dropped.
    for (let i = 0; i < 101; i++) {
      await seedGenerationEvent("generation.completed", {
        model: `m${i}`,
        provider: "p",
        totalTokens: 1,
        latencyMs: 1,
      },);
    }

    const res = await getLlmUsage();
    expect(res.status,).toBe(200,);
    const body = await res.json() as RollupBody & { truncated?: boolean; scanned?: number; droppedEvents?: number };
    expect(body.truncated,).toBe(true,);
    expect(body.droppedEvents,).toBeGreaterThanOrEqual(1,);
    expect(body.scanned,).toBeGreaterThanOrEqual(100,);
    expect((body.rollups ?? []).length,).toBe(100,);
  });
},);
