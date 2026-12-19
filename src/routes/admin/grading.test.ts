// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin grading read surface: authz, bounded responses, allowlisted fields,
 * and explicit unknown/null metrics.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import {
  admitAliasDispatch,
  ALIAS_APPROVALS_KEY,
  ALIAS_AUDIT_KEY,
  type AliasEntry,
  identityKey,
  loadAliasRegistry,
} from "../../models/free-to-paid-alias";
import type { GradingCharacteristicRow, } from "../../models/grading-shadow";
import { createTestDb, resetTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { gradingRoutes, } from "./grading";

const CHARACTERISTICS = "/api/admin/grading/characteristics";
const RUNS = "/api/admin/grading/runs";
const DECISIONS = "/api/admin/grading/decisions";
const ALIASES = "/api/admin/grading/aliases";
const PATHS = [CHARACTERISTICS, RUNS, DECISIONS,] as const;

type NullableMetric =
  | "confidence"
  | "sample_count"
  | "quality_score"
  | "latency_p50_ms"
  | "latency_p95_ms"
  | "cost_per_1k_observed";

type SeedCharacteristic = {
  [K in keyof GradingCharacteristicRow]: K extends NullableMetric ? number | null : GradingCharacteristicRow[K];
};

/** @param opts - database handle and derived role for the fake request */
function makeApp(opts: { db: Kysely<DB>; userRole: string | null },): Elysia {
  const app = new Elysia({ name: "test-admin-grading", },);
  const userRole = opts.userRole;
  if (userRole !== null) {
    app.derive((): { userId: string; userRole: string } => ({
      userId: `test-user-${userRole}`,
      userRole,
    }));
  }

  return app.use(gradingRoutes({ database: opts.db, }, "/api",),);
}

/** @param overrides - fields to vary from a complete, in-window row */
function characteristic(overrides: Partial<SeedCharacteristic> = {},): SeedCharacteristic {
  const now = new Date().toISOString();
  return {
    provider: "openai",
    model: "gpt-test",
    profile: "general",
    tier: "fast",
    task_type: "chat",
    surface: "web",
    context_band: "short",
    verdict: "good",
    confidence: 0.8,
    sample_count: 10,
    use_scenario_tags_json: '["reasoning"]',
    pitfall_tags_json: '["verbosity"]',
    evidence_refs_json: '["hash-a"]',
    quality_score: 0.95,
    error_rate: 0.05,
    latency_p50_ms: 400,
    latency_p95_ms: 900,
    cost_per_1k_observed: 0.001,
    window_start: now,
    window_end: now,
    last_graded_at: now,
    rubric_version: "v1",
    source: "generation_attempts",
    ...overrides,
  };
}

/** @param opts - database handle and row fields */
async function seedCharacteristic(
  opts: { db: Kysely<DB>; overrides?: Partial<SeedCharacteristic> },
): Promise<void> {
  await opts.db.insertInto("model_characteristics",).values({
    id: crypto.randomUUID(),
    ...characteristic(opts.overrides ?? {},),
  },).execute();
}

/** @param opts - database handle and stored stats payload */
async function seedRun(opts: { db: Kysely<DB>; statsJson: string },): Promise<void> {
  const now = new Date().toISOString();
  await opts.db.insertInto("grading_runs",).values({
    id: crypto.randomUUID(),
    kind: "shadow",
    status: "completed",
    rubric_version: "v1",
    filter_json: '{"source":"generation_attempts"}',
    source_cursor_from: now,
    source_cursor_to: now,
    idempotency_key: `test-${crypto.randomUUID()}`,
    started_at: now,
    finished_at: now,
    stats_json: opts.statsJson,
    created_at: now,
    created_by: "user-SECRET",
  },).execute();
}

let db: Kysely<DB>;
let sqlite: TestDb["sqlite"];

beforeAll(async () => {
  const created = await createTestDb();
  db = created.db;
  sqlite = created.sqlite;
},);

beforeEach(() => {
  resetTestDb(sqlite,);
},);

afterAll(async () => {
  await db.destroy();
},);

describe("admin grading — permission gate", () => {
  test("non-admin roles are denied on every read endpoint", async () => {
    for (const role of ["user", "moderator",]) {
      const app = makeApp({ db, userRole: role, },);
      for (const path of PATHS) {
        const res = await app.handle(new Request(`http://localhost${path}`,),);
        expect(res.status,).toBe(403,);
      }
    }
  });

  test("missing identity is denied before the role check", async () => {
    const app = makeApp({ db, userRole: null, },);
    const res = await app.handle(new Request(`http://localhost${CHARACTERISTICS}`,),);
    expect(res.status,).toBe(401,);
  });
});

describe("admin grading — bounded responses", () => {
  test("limit caps rows and flags truncation", async () => {
    await seedCharacteristic({ db, overrides: { model: "m1", }, },);
    await seedCharacteristic({ db, overrides: { model: "m2", }, },);
    await seedRun({ db, statsJson: '{"observations":3}', },);
    await seedRun({ db, statsJson: '{"observations":4}', },);
    const app = makeApp({ db, userRole: "admin", },);

    const characteristics = await app.handle(
      new Request(`http://localhost${CHARACTERISTICS}?limit=1`,),
    );

    expect(characteristics.status,).toBe(200,);
    const cBody = await characteristics.json() as { rows: unknown[]; truncated: boolean };
    expect(cBody.rows.length,).toBe(1,);
    expect(cBody.truncated,).toBe(true,);

    const runs = await app.handle(new Request(`http://localhost${RUNS}?limit=1`,),);
    const rBody = await runs.json() as { rows: unknown[]; truncated: boolean };
    expect(rBody.rows.length,).toBe(1,);
    expect(rBody.truncated,).toBe(true,);
  });

  test("invalid limit and windows beyond 7d are rejected", async () => {
    const app = makeApp({ db, userRole: "admin", },);
    for (
      const url of [
        `${CHARACTERISTICS}?limit=abc`,
        `${RUNS}?limit=0`,
        `${DECISIONS}?since=8d`,
      ]
    ) {
      const res = await app.handle(new Request(`http://localhost${url}`,),);
      expect(res.status,).toBe(400,);
    }
  });
});

describe("admin grading — redaction and missing metrics", () => {
  test("no PII, prompts, raw ids or stored payloads on the wire", async () => {
    await seedCharacteristic({
      db,
      overrides: {
        use_scenario_tags_json: '["SECRET_PROMPT"]',
        evidence_refs_json: '["SECRET_CHAT"]',
      },
    },);

    await seedRun({ db, statsJson: '{"observations":1,"user_id":"SECRET_USER"}', },);
    const app = makeApp({ db, userRole: "admin", },);
    const bodies: unknown[] = [];
    for (const path of PATHS) {
      const res = await app.handle(new Request(`http://localhost${path}`,),);
      bodies.push(await res.json(),);
    }

    const wire = JSON.stringify(bodies,);
    for (
      const forbidden of [
        "SECRET_PROMPT",
        "SECRET_CHAT",
        "SECRET_USER",
        "event_data",
        "user_id",
        "chat_id",
        "session_id",
        "prompt",
        "content",
        "created_by",
        "idempotency_key",
        "filter_json",
        "stats_json",
      ]
    ) {
      expect(wire.includes(forbidden,),).toBe(false,);
    }
  });

  test("unobserved metrics stay null and unconfident decisions are unknown", async () => {
    await seedCharacteristic({
      db,
      overrides: {
        verdict: "good",
        confidence: null,
        sample_count: null,
        quality_score: null,
        latency_p50_ms: null,
        latency_p95_ms: null,
        cost_per_1k_observed: null,
      },
    },);

    await seedCharacteristic({ db, overrides: { model: "m2", confidence: 0.8, }, },);
    const app = makeApp({ db, userRole: "admin", },);

    const cRes = await app.handle(new Request(`http://localhost${CHARACTERISTICS}`,),);
    const cBody = await cRes.json() as {
      rows: Array<{
        confidence: number | null;
        sampleCount: number | null;
        qualityScore: number | null;
        latencyP50Ms: number | null;
        costPer1kObserved: number | null;
      }>;
    };

    const missing = cBody.rows.find((r,) => r.confidence === null);
    expect(missing,).not.toBeUndefined();
    expect(missing?.sampleCount,).toBeNull();
    expect(missing?.qualityScore,).toBeNull();
    expect(missing?.latencyP50Ms,).toBeNull();
    expect(missing?.costPer1kObserved,).toBeNull();

    const dRes = await app.handle(new Request(`http://localhost${DECISIONS}`,),);
    const dBody = await dRes.json() as {
      rows: Array<{ decision: string; avgConfidence: number | null; sampleCount: number | null }>;
    };

    const unknown = dBody.rows.find((r,) => r.decision === "unknown");
    expect(unknown,).not.toBeUndefined();
    expect(unknown?.avgConfidence,).toBeNull();
    expect(unknown?.sampleCount,).toBeNull();
    expect(dBody.rows.some((r,) => r.decision === "good" && r.avgConfidence === 0.8),).toBe(true,);
  });
});

describe("admin grading — alias approvals", () => {
  const from = { provider: "openrouter", model: "vendor:free", flavor: "generic-acp", profile: "free", };
  const to = { provider: "openrouter", model: "vendor:pro", flavor: "generic-acp", profile: "paid", };

  function approval(overrides: Partial<AliasEntry> = {},): AliasEntry {
    return {
      from,
      to,
      targetCost: "paid",
      evidenceUrl: "https://openrouter.ai/docs/guides/routing/model-variants/free",
      observedAt: new Date(Date.now() - 60_000,).toISOString(),
      optIn: "opted-in",
      tosAck: "acknowledged",
      cap: { kind: "bounded", limitUsd: 10, spentUsd: 2, },
      ...overrides,
    };
  }

  /** @param body - approval body @param role - caller role (null = anonymous) */
  function post(body: unknown, role: string | null,): Promise<Response> {
    const app = makeApp({ db, userRole: role, },);
    return app.handle(
      new Request(`http://localhost${ALIASES}`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify(body,),
      },),
    );
  }

  test("only admin.system callers can approve aliases", async () => {
    for (const role of ["user", "moderator", null,]) {
      const res = await post(approval(), role,);
      expect([401, 403,],).toContain(res.status,);
    }
  });

  test("approval stores the entry and audit identity key without echoing the body", async () => {
    const res = await post(approval(), "admin",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { identityKey?: string };
    expect(body.identityKey,).toBe(identityKey(from,),);

    const stored = await db.selectFrom("system_config",).select("value",)
      .where("key", "=", ALIAS_APPROVALS_KEY,).executeTakeFirst();

    expect(stored,).toBeDefined();
    const entries = JSON.parse(stored!.value,) as AliasEntry[];
    expect(entries,).toHaveLength(1,);
    expect(entries[0]?.to.model,).toBe(to.model,);

    const audit = await db.selectFrom("system_config",).select("value",)
      .where("key", "=", ALIAS_AUDIT_KEY,).executeTakeFirst();

    const rows = JSON.parse(audit!.value,) as Array<{ identity_key: string; approved_by: string }>;
    expect(rows[0]?.identity_key,).toBe(identityKey(from,),);
    expect(rows[0]?.approved_by,).toBe("test-user-admin",);

    const registry = await loadAliasRegistry(db,);
    expect(
      admitAliasDispatch(registry, {
        requested: from,
        candidate: to,
        candidateCost: "paid",
        now: new Date().toISOString(),
      },).admitted,
    ).toBe(true,);
  });

  test("invalid entries fail closed at the boundary", async () => {
    const cases: unknown[] = [
      approval({ evidenceUrl: "javascript:alert(1)", },),
      approval({ optIn: "not-opted-in", },),
      approval({ from: { ...from, model: "sk-secret-12345678", }, },),
      approval({ cap: { kind: "bounded", limitUsd: 0, spentUsd: 0, }, },),
    ];

    for (const body of cases) {
      const res = await post(body, "admin",);
      expect([400, 422,],).toContain(res.status,);
    }

    const stored = await db.selectFrom("system_config",).select("value",)
      .where("key", "=", ALIAS_APPROVALS_KEY,).executeTakeFirst();

    expect(stored,).toBeUndefined();
  });
});
