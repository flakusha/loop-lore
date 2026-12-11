// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/autonomy/governor/index.ts — Autonomy rate governor
//
// Pure module: no scheduler / tick-driver / cron dependency. The gate
// sequence (config resolve → read row → window check → upsert) reads as one
// ordered transaction; the row cache lives in ./cache.ts and cap resolution
// in ./caps.ts so this file stays under the 250-line size gate. Emits
// `governor.budget.exceeded` once per denial, fire-and-forget.
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { toDate, } from "../../utils/date";
import { BudgetCache, } from "./cache";
import { capFromConfig, resolveScopeConfig, } from "./caps";
import { emitBudgetExceeded, } from "./deny";
import { isKillSwitchEngaged, } from "./kill-switch";
import { LIMIT_CATALOG, } from "./limits";
import type {
  AutonomyScope,
  BudgetRow,
  GovernedWindow,
  GovernorLimitName,
  GovernorResult,
  TryConsumeOptions,
} from "./types";
import { effectiveWindow, } from "./window";
export { LIMIT_CATALOG, } from "./limits";
export type {
  AutonomyScope,
  BudgetRow,
  GovernedWindow,
  GovernorLimit,
  GovernorLimitCatalog,
  GovernorLimitName,
  GovernorResult,
  TryConsumeOptions,
} from "./types";

/** Cache TTL: how long a cached budget row is trusted. Short, so a
 *  missed writer can't keep the cache stale for long.
 *  ponytail: per-process in-memory cache; per-machine consistency
 *  would need Redis/etc. (current single-process deploy).
 */
const DEFAULT_CACHE_TTL_MS = 1000;

/**
 * Autonomy rate governor.
 *
 * Pure module — instantiate per scheduler / tick-driver / future
 * consumer. NOT a process singleton: each consumer owns its instance
 * (single instance per scheduler is fine; multiple instances across
 * workers read/write the same DB table).
 */
export class AutonomyGovernor {
  readonly #cache: BudgetCache;

  constructor(opts?: { cacheTtlMs?: number },) {
    this.#cache = new BudgetCache(opts?.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS,);
  }

  /** Test helper: drop the in-memory cache (no-op on production deploy). */
  resetCache(): void {
    this.#cache.clear();
  }

  /**
   * Read the current budget for a scope WITHOUT consuming from it.
   *
   * The settings UI needs "remaining / resets at" but must not spend a
   * tick to ask. Same cap and window derivation as `tryConsume`, so a
   * peeked number matches what the next consume would act on.
   *
   * @param db
   * @param scope
   * @param limitName
   * @param opts
   * @returns the window in force now; `remaining` is capacity, not a decision
   */
  async peek(
    db: Kysely<DB>,
    scope: AutonomyScope,
    limitName: GovernorLimitName,
    opts: TryConsumeOptions = {},
  ): Promise<GovernedWindow> {
    const limit = LIMIT_CATALOG[limitName];
    const nowMs = opts.nowMs ?? Date.now();
    const cap = opts.cap !== undefined
      ? opts.cap
      : capFromConfig(scope, await resolveScopeConfig(db, { scope, opts, },),);

    if (cap === null) {
      return { remaining: null, resetAt: nowMs + limit.windowMs, cap: null, count: 0, };
    }

    const row = await this.#cache.load(db, { scope, limitName, nowMs, },);
    const win = effectiveWindow(row, limit, nowMs,);
    return {
      remaining: Math.max(0, cap - win.count,),
      resetAt: win.resetAtMs,
      cap,
      count: win.count,
    };
  }

  /**
   * Attempt to consume one unit of `limitName` for `scope`.
   *
   * Steps:
   *   1. Resolve cap (caller override > scope kind default from config).
   *   2. Read the persisted row (cache → DB fallback).
   *   3. Fold the row into the window in force now (see ./window.ts).
   *   4. Compute nextCount = current + 1. If nextCount > cap → deny,
   *      emit telemetry, do NOT mutate the row (so a denied consume
   *      cannot keep the gate tripped forever).
   *   5. Else: UPSERT the row with window_start_at = the window's own
   *      start, count = nextCount. Update cache.
   *
   * @param db
   * @param scope
   * @param limitName
   * @param opts
   * @returns Decision + remaining + resetAt. Caller MUST check `ok`.
   */
  async tryConsume(
    db: Kysely<DB>,
    scope: AutonomyScope,
    limitName: GovernorLimitName,
    opts: TryConsumeOptions = {},
  ): Promise<GovernorResult> {
    const limit = LIMIT_CATALOG[limitName];
    const nowMs = opts.nowMs ?? Date.now();
    const nowIso = toDate(nowMs,).toISOString();

    // Global kill switch: engaged → every consume denies, even unbounded
    // (`unlimited-stress`) scopes. Checked before the cap path so the
    // flag wins over the dev/stress preset, and before any DB work so a
    // killed consume never advances a counter or writes a row.
    if (isKillSwitchEngaged()) {
      emitBudgetExceeded(db, opts, {
        scope,
        limitName,
        cap: 0,
        windowCount: 0,
        windowResetAt: toDate(nowMs + limit.windowMs,).toISOString(),
        timestamp: nowIso,
        killSwitch: true,
      },);

      return { ok: false, remaining: 0, resetAt: nowMs + limit.windowMs, cap: 0, count: 0, };
    }

    // Step 1: resolve cap (caller override > scope default). When the
    // caller supplies `opts.cap` explicitly we skip the config SELECT —
    // the resolver reads 2–3 rows on every call.
    const cap = opts.cap !== undefined
      ? opts.cap
      : capFromConfig(scope, await resolveScopeConfig(db, { scope, opts, },),);

    // Unbounded: no DB work, no telemetry.
    if (cap === null) {
      return {
        ok: true,
        remaining: Number.MAX_SAFE_INTEGER,
        resetAt: nowMs + limit.windowMs,
        cap: null,
        count: 0,
      };
    }

    // Step 2–3: read the row and fold it into the current window.
    // Step 2-5: CAS loop. Read, fold window, cap-check, then write ONLY if
    // the persisted row still matches what was read (window_count +
    // window_start_at). A concurrent consume that landed first fails the
    // CAS; cache is dropped and the loop re-reads, so parallel callers can
    // never overrun the cap.
    const MAX_CAS_ATTEMPTS = 16;
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
      const row = await this.#cache.load(db, { scope, limitName, nowMs, },);
      const win = effectiveWindow(row, limit, nowMs,);
      const nextCount = win.count + 1;

      // Step 4: cap check.
      if (nextCount > cap) {
        // Persist NO mutation — denied consume must not advance the counter.
        // Update cache to reflect current (un-mutated) truth so the next
        // tryConsume within TTL doesn't re-read from DB.
        const unchangedRow: BudgetRow = row ?? {
          scope_kind: scope.kind,
          scope_id: scope.id,
          limit_name: limitName,
          window_start_at: nowIso,
          window_count: 0,
          updated_at: nowIso,
        };

        this.#cache.write(scope, limitName, unchangedRow, nowMs,);
        emitBudgetExceeded(db, opts, {
          scope,
          limitName,
          cap,
          windowCount: win.count,
          windowResetAt: toDate(win.resetAtMs,).toISOString(),
          timestamp: nowIso,
        },);

        return { ok: false, remaining: 0, resetAt: win.resetAtMs, cap, count: win.count, };
      }

      // Step 5: conditional write of the new count. window_start_at stays anchored to the
      // window's own start — NOT nowMs — so each successful consume does NOT
      // slide the window forward. Only a real reset moves it.
      const activeStartIso = toDate(win.startMs,).toISOString();
      let written: boolean;
      if (row === null) {
        const inserted = await db
          .insertInto("autonomy_budget",)
          .values({
            scope_kind: scope.kind,
            scope_id: scope.id,
            limit_name: limitName,
            window_start_at: activeStartIso,
            window_count: nextCount,
            updated_at: nowIso,
          },)
          .onConflict((oc,) => oc.columns(["scope_kind", "scope_id", "limit_name",],).doNothing())
          .executeTakeFirst();

        written = Number(inserted?.numInsertedOrUpdatedRows ?? 0,) > 0;
      } else {
        const updated = await db
          .updateTable("autonomy_budget",)
          .set({
            window_start_at: activeStartIso,
            window_count: nextCount,
            updated_at: nowIso,
          },)
          .where("scope_kind", "=", scope.kind,)
          .where("scope_id", "=", scope.id,)
          .where("limit_name", "=", limitName,)
          .where("window_count", "=", row.window_count,)
          .where("window_start_at", "=", row.window_start_at,)
          .executeTakeFirst();

        written = Number(updated?.numUpdatedRows ?? 0,) > 0;
      }

      if (!written) {
        this.#cache.clear();
        continue;
      }

      this.#cache.write(scope, limitName, {
        scope_kind: scope.kind,
        scope_id: scope.id,
        limit_name: limitName,
        window_start_at: activeStartIso,
        window_count: nextCount,
        updated_at: nowIso,
      }, nowMs,);

      return { ok: true, remaining: cap - nextCount, resetAt: win.resetAtMs, cap, count: nextCount, };
    }

    throw new Error("autonomy governor: consume contention exceeded CAS retries",);
  }
}
