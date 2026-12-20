// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared (provider, model) token ledger (autorouting Slice 8).
 *
 * Mirrors the in-memory `UsageLedger` pattern (rolling windows, externally
 * reported quota folded in, lazy reset on check) but keyed by
 * (provider, model) instead of ACP profile. Two pools:
 * - instance pool: server-keyed calls (server default / instance apiKey)
 * - per-user pool: BYO-key calls, attributed to the key owner; BYO turns
 *   never debit the instance pool and instance exhaustion never blocks them
 *
 * In-memory only, like `UsageLedger` — no DB persistence (a restart resets
 * the counters; quota reports re-fold on the next 429).
 */
import { type LedgerClock, realClock, } from "../../integrations/harness/usage-ledger";
import { parseExpiryMs, } from "../../utils/date";

/** Which pool a debit lands in. */
export type TokenPoolScope = { kind: "instance" } | { kind: "user"; userId: string };

/** The shared instance pool (all server-keyed calls). */
export const INSTANCE_POOL: TokenPoolScope = { kind: "instance", };

/**
 * Resolve the pool for one dispatch: a BYO key (present apiKey) owned by a
 * known user debits that user's pool; everything else is instance-keyed.
 * @param userId - ledgerUserId threaded from the BYO seam, when known
 * @param apiKey - the per-attempt resolved apiKey, when a BYO key resolved
 * @returns the pool scope
 */
export function poolScopeFor(userId: string | undefined, apiKey: string | undefined,): TokenPoolScope {
  return userId !== undefined && apiKey !== undefined ? { kind: "user", userId, } : INSTANCE_POOL;
}

/** One externally reported quota state, folded like `UsageLedger.applyUsageReports`. */
export interface TokenQuotaReport {
  status: string;
  /** ISO timestamp when the quota window resets, or null. */
  resetsAt: string | null;
}

interface TokenEntry {
  calls: number[];
  tokens: Array<[number, number,]>;
  quotaExhausted: boolean;
  quotaResetAt: number | null;
}

/** Rolling windows, mirroring `UsageLedger`: rpm = 60s, tokensPerDay = 24h. */
const CALL_WINDOW_MS = 60_000;
const DAY_WINDOW_MS = 86_400_000;

/** Read-only view of one (pool, provider, model) entry. */
export interface TokenLedgerSnapshot {
  scope: TokenPoolScope;
  provider: string;
  model: string;
  callsInWindow: number;
  tokensInDay: number;
  quotaResetAt: number | null;
}

/** (provider, model) hit counter + tokens, instance vs per-user pools. */
export class TokenLedger {
  private readonly entries = new Map<string, TokenEntry>();
  private readonly clock: LedgerClock;

  /**
   * @param clock - time source; defaults to wall clock
   */
  constructor(clock: LedgerClock = realClock,) {
    this.clock = clock;
  }

  /**
   * Record one finished dispatch against its pool.
   * @param opts - scope (instance pool or the BYO owner user pool), provider
   *   name, model id, and total tokens (in + out) consumed, 0 when unknown
   */
  record(opts: { scope: TokenPoolScope; provider: string; model: string; tokens: number },): void {
    const now = this.clock();
    const entry = this.entry(opts.scope, opts.provider, opts.model,);
    entry.calls.push(now,);
    entry.tokens.push([now, Math.max(0, opts.tokens,),],);
    this.prune(entry, now,);
  }

  /**
   * Fold external quota reports in: an exhausted report blocks the entry
   * until its window resets (furthest reset wins); other statuses are no-ops.
   * @param opts - pool scope, provider name, model id, and normalized
   *   reports (or null when unsupported)
   */
  applyUsageReports(opts: {
    scope: TokenPoolScope;
    provider: string;
    model: string;
    reports: TokenQuotaReport[] | null;
  },): void {
    if (opts.reports === null) { return; }
    const entry = this.entry(opts.scope, opts.provider, opts.model,);
    for (const r of opts.reports) {
      if (r.status !== "exhausted") { continue; }
      entry.quotaExhausted = true;
      const resetMs = r.resetsAt !== null ? parseExpiryMs(r.resetsAt,) : null;
      if (entry.quotaResetAt === null || (resetMs !== null && resetMs > entry.quotaResetAt)) {
        entry.quotaResetAt = resetMs;
      }
    }
  }

  /**
   * Whether this entry is currently exhausted (quota report not yet reset,
   * or rolling tokens at/over `tokensPerDay` when a cap is supplied).
   * Expired quota state is cleared lazily here, mirroring `UsageLedger.check`.
   * @param opts - pool scope, provider name, model id, and optional
   *   rolling tokensPerDay cap (absent = quota-only)
   * @returns true when the entry must not take new auto-routed calls
   */
  isExhausted(opts: {
    scope: TokenPoolScope;
    provider: string;
    model: string;
    tokensPerDay?: number;
  },): boolean {
    const entry = this.entries.get(keyOf(opts.scope, opts.provider, opts.model,),);
    if (!entry) { return false; }
    const now = this.clock();
    this.prune(entry, now,);
    if (entry.quotaExhausted) {
      if (entry.quotaResetAt !== null && now >= entry.quotaResetAt) {
        entry.quotaExhausted = false;
        entry.quotaResetAt = null;
      } else {
        return true;
      }
    }

    if (opts.tokensPerDay !== undefined) {
      return entry.tokens.reduce((sum, [, t,],) => sum + t, 0,) >= opts.tokensPerDay;
    }

    return false;
  }

  /**
   * Remaining tokens under an optional rolling tokensPerDay cap
   * (cap − used in the last 24h, clamped at 0; no cap = unbounded).
   * @param opts - pool scope, provider name, model id, optional cap
   * @returns tokens left today, or Infinity when no cap is set
   */
  remainingTokens(opts: {
    scope: TokenPoolScope;
    provider: string;
    model: string;
    tokensPerDay?: number;
  },): number {
    if (opts.tokensPerDay === undefined) { return Number.POSITIVE_INFINITY; }
    const entry = this.entries.get(keyOf(opts.scope, opts.provider, opts.model,),);
    if (!entry) { return opts.tokensPerDay; }
    this.prune(entry, this.clock(),);
    const used = entry.tokens.reduce((sum, [, t,],) => sum + t, 0,);
    return Math.max(0, opts.tokensPerDay - used,);
  }

  /**
   * Read entries without creating any (insertion order). With no scope
   * argument, every pool is reported.
   * @param scope - restrict to one pool, when given
   * @returns one snapshot per known entry
   */
  snapshot(scope?: TokenPoolScope,): TokenLedgerSnapshot[] {
    const now = this.clock();
    const rows: TokenLedgerSnapshot[] = [];
    for (const [key, entry,] of this.entries) {
      const parsed = parseKey(key,);
      if (scope !== undefined && !samePool(parsed.scope, scope,)) {
        continue;
      }

      rows.push({
        scope: parsed.scope,
        provider: parsed.provider,
        model: parsed.model,
        callsInWindow: entry.calls.filter((t,) => now - t < CALL_WINDOW_MS).length,
        tokensInDay: entry.tokens.reduce((sum, [t, tokens,],) => (now - t < DAY_WINDOW_MS ? sum + tokens : sum), 0,),
        quotaResetAt: entry.quotaResetAt,
      },);
    }

    return rows;
  }

  private entry(scope: TokenPoolScope, provider: string, model: string,): TokenEntry {
    const key = keyOf(scope, provider, model,);
    let e = this.entries.get(key,);
    if (!e) {
      e = { calls: [], tokens: [], quotaExhausted: false, quotaResetAt: null, };
      this.entries.set(key, e,);
    }

    return e;
  }

  private prune(entry: TokenEntry, now: number,): void {
    entry.calls = entry.calls.filter((t,) => now - t < CALL_WINDOW_MS);
    entry.tokens = entry.tokens.filter(([t,],) => now - t < DAY_WINDOW_MS);
  }
}

function samePool(a: TokenPoolScope, b: TokenPoolScope,): boolean {
  if (a.kind === "instance" && b.kind === "instance") { return true; }
  if (a.kind === "user" && b.kind === "user") { return a.userId === b.userId; }
  return false;
}

function keyOf(scope: TokenPoolScope, provider: string, model: string,): string {
  const pool = scope.kind === "instance" ? "instance" : `user:${scope.userId}`;
  return `${pool}\u0000${provider}\u0000${model}`;
}

function parseKey(key: string,): { scope: TokenPoolScope; provider: string; model: string } {
  const [pool, provider, model,] = key.split("\u0000",);
  return {
    scope: pool === "instance" ? INSTANCE_POOL : { kind: "user", userId: pool!.slice("user:".length,), },
    provider: provider ?? "",
    model: model ?? "",
  };
}

/** Process-wide shared ledger instance (generation surfaces + aux). */
export const sharedTokenLedger = new TokenLedger();
