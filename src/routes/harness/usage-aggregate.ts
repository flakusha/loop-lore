// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Admin per-harness usage aggregate (TASK-harness-usage-aggregate-endpoint).
 *
 * SQL-backed over `harness_runs` plus `harness_queue_turns` for queue wait;
 * never reads the volatile in-memory ledger and works without a composed
 * harness runtime. Local-instance only: rows are scoped by the run instance
 * slug and the queue owner slug.
 */
import { Elysia, t, } from "elysia";
import { type Kysely, sql, } from "kysely";
import { resolveInstanceSlugOrNull, } from "../../config/state-dir";
import type { DB, } from "../../db/schema";
import { getHarnessAdminSettings, } from "../../integrations/harness/admin-settings";
import { DEFAULT_HARNESS_FLAVOR, } from "../../integrations/harness/flavor-factories";
import { requirePermission, } from "../../middleware/permissions";
import { ErrorResponse, } from "../../validation/schemas";
import { ErrorCode, HttpStatus, jsonError, jsonResponse, } from "../http-utils";

/** One aggregate row on the wire. */
const HarnessUsageAggregateRowSchema = t.Object({
  profile: t.String(),
  flavor: t.String(),
  runs: t.Integer(),
  turns: t.Integer(),
  sessions: t.Integer(),
  tokensIn: t.Integer(),
  tokensOut: t.Integer(),
  costUsd: t.Number(),
  wallTimeMs: t.Integer(),
  queueWaitMs: t.Integer(),
  errors: t.Integer(),
  lastUsedAt: t.Union([t.String(), t.Null(),],),
},);

/** `GET /api/v1/harness/usage/aggregate` body. */
const HarnessUsageAggregateResponse = t.Object({
  items: t.Array(HarnessUsageAggregateRowSchema,),
},);

/** Options for the aggregate route. */
export interface HarnessUsageAggregateRouteOptions {
  database: Kysely<DB>;
  /** Local instance slug; omitted resolves from env, null forces the 503 path. */
  instanceSlug?: string | null;
}

interface UsageAccumulator {
  profile: string;
  flavor: string;
  runs: number;
  turns: number;
  sessions: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  wallTimeMs: number;
  queueWaitMs: number;
  errors: number;
  lastUsedAt: string | null;
}

/** Configured profile name → flavor mapping (admin settings default flavor included). */
function configuredFlavors(): Map<string, string> {
  return new Map(
    getHarnessAdminSettings().profiles.map((profile,) => [
      profile.name,
      profile.flavor || DEFAULT_HARNESS_FLAVOR,
    ]),
  );
}

function latestTimestamp(a: string | null, b: string | null,): string | null {
  if (a === null) { return b; }
  if (b === null) { return a; }
  return b > a ? b : a;
}

function aggregateKey(profile: string, flavor: string,): string {
  return `${profile}\u0000${flavor}`;
}

/**
 * Aggregate local-instance harness usage rows by profile and effective flavor.
 * @param database - database handle
 * @param instanceSlug - local instance slug
 * @returns sorted per-profile/flavor rows
 */
export async function aggregateHarnessUsage(
  database: Kysely<DB>,
  instanceSlug: string,
): Promise<UsageAccumulator[]> {
  const flavors = configuredFlavors();
  const flavorCases = [...flavors.entries(),].map(([name, flavor,],) => sql`when ${name} then ${flavor}`);
  const profileFlavor = flavorCases.length === 0
    ? sql`${DEFAULT_HARNESS_FLAVOR}`
    : sql`case "profile" ${sql.join(flavorCases, sql` `,)} else ${DEFAULT_HARNESS_FLAVOR} end`;

  const effectiveFlavor = sql<string>`coalesce("flavor", ${profileFlavor})`;
  const byKey = new Map<string, UsageAccumulator>();

  const entry = (profile: string, flavor: string,): UsageAccumulator => {
    const key = aggregateKey(profile, flavor,);
    let acc = byKey.get(key,);
    if (acc === undefined) {
      acc = {
        profile,
        flavor,
        runs: 0,
        turns: 0,
        sessions: 0,
        tokensIn: 0,
        tokensOut: 0,
        costUsd: 0,
        wallTimeMs: 0,
        queueWaitMs: 0,
        errors: 0,
        lastUsedAt: null,
      };

      byKey.set(key, acc,);
    }

    return acc;
  };

  const runRows = await database
    .selectFrom("harness_runs",)
    .select([
      sql<string>`coalesce("profile", ${"unknown"})`.as("profile",),
      sql<string>`${effectiveFlavor}`.as("flavor",),
      sql<number>`count(*)`.as("runs",),
      sql<number>`count(distinct "turn_id")`.as("turns",),
      sql<number>`count(distinct "acp_session_id")`.as("sessions",),
      sql<number>`coalesce(sum("tokens_in"), 0)`.as("tokensIn",),
      sql<number>`coalesce(sum("tokens_out"), 0)`.as("tokensOut",),
      sql<number>`coalesce(sum("cost_usd"), 0)`.as("costUsd",),
      sql<number>`coalesce(sum("latency_ms"), 0)`.as("wallTimeMs",),
      sql<number>`sum(case when "status" != ${"ok"} then 1 else 0 end)`.as("errors",),
      sql<string | null>`max("started_at")`.as("lastUsedAt",),
    ],)
    .where("instance_id", "=", instanceSlug,)
    .groupBy([sql<string>`coalesce("profile", ${"unknown"})`, effectiveFlavor,],)
    .execute();

  for (const row of runRows) {
    const acc = entry(row.profile, row.flavor,);
    acc.runs += Math.round(Number(row.runs,),);
    acc.turns += Math.round(Number(row.turns,),);
    acc.sessions += Math.round(Number(row.sessions,),);
    acc.tokensIn += Math.round(Number(row.tokensIn,),);
    acc.tokensOut += Math.round(Number(row.tokensOut,),);
    acc.costUsd += Number(row.costUsd,);
    acc.wallTimeMs += Math.round(Number(row.wallTimeMs,),);
    acc.errors += Math.round(Number(row.errors,),);
    acc.lastUsedAt = latestTimestamp(acc.lastUsedAt, row.lastUsedAt,);
  }

  const queueRows = await database
    .selectFrom("harness_queue_turns",)
    .select([
      "profile",
      sql<number>`coalesce(sum(max(0, (julianday("started_at") - julianday("created_at")) * 86400000)), 0)`
        .as("queueWaitMs",),
      sql<string | null>`max("started_at")`.as("lastUsedAt",),
    ],)
    .where("owner_slug", "=", instanceSlug,)
    .where("started_at", "is not", null,)
    .groupBy("profile",)
    .execute();

  for (const row of queueRows) {
    const profile = row.profile || "unknown";
    const flavor = flavors.get(profile,) ?? DEFAULT_HARNESS_FLAVOR;
    const acc = entry(profile, flavor,);
    acc.queueWaitMs += Math.round(Number(row.queueWaitMs,),);
    acc.lastUsedAt = latestTimestamp(acc.lastUsedAt, row.lastUsedAt,);
  }

  return [...byKey.values(),]
    .map((row,) => ({ ...row, costUsd: Math.round(row.costUsd * 10000,) / 10000, }))
    .sort((a, b,) => (a.flavor === b.flavor ? a.profile.localeCompare(b.profile,) : a.flavor.localeCompare(b.flavor,)));
}

const LOCAL_INSTANCE_UNAVAILABLE = {
  message: "local instance identity unavailable for usage aggregation",
  status: HttpStatus.ServiceUnavailable,
  code: ErrorCode.ServiceUnavailable,
} as const;

/**
 * Build the harness usage aggregate route plugin.
 * @param opts - database and local instance slug seam
 * @param prefix - mount prefix
 * @returns The Elysia plugin, ready for `.use()`.
 */
export function harnessUsageAggregateRoutes(
  opts: HarnessUsageAggregateRouteOptions,
  prefix = "/api/v1",
) {
  const guard = requirePermission("admin.system",);
  const denied = { 403: ErrorResponse, } as const;

  return new Elysia({ name: "harness-usage-aggregate", },)
    .guard({ beforeHandle: guard, }, (app,) =>
      app.get(`${prefix}/harness/usage/aggregate`, async () => {
        const slug = opts.instanceSlug === undefined ? resolveInstanceSlugOrNull() : opts.instanceSlug;
        if (slug === null) { return jsonError(LOCAL_INSTANCE_UNAVAILABLE,); }

        const items = await aggregateHarnessUsage(opts.database, slug,);
        return jsonResponse({ items, },);
      }, {
        response: { 200: HarnessUsageAggregateResponse, 401: ErrorResponse, 503: ErrorResponse, ...denied, },
      },),);
}
