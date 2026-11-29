// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/assistant/session-budget.ts
//
// Per-session budget + repeat-call loop guard for assistant tool calls.
//
// Sits ON TOP of the per-tool `ToolLimits` (src/assistant/capabilities.ts):
// per-tool limits bound ONE call, this module bounds a whole session
// (max tool calls, max output bytes, max wall time) and detects repeated
// identical calls (same tool + same args): confirm-at-N, hard-stop-at-M.
//
// In-memory only — no DB. Counters live for the session's wall-time window
// and are pruned lazily on access. All time flows through an injectable
// `now` seam so tests are deterministic.

/** Budget ceilings for one assistant session (defaults, constants on purpose). */
import { safeJsonStringify, } from "../utils";

export const SESSION_BUDGET_DEFAULTS = {
  /** Max tool calls in one session window. */
  maxToolCalls: 200,
  /** Max cumulative handler output bytes in one session window. */
  maxOutputBytes: 4_000_000,
  /** Wall-time window: counters expire after this long since first call. */
  wallMs: 15 * 60_000,
} as const;

/** Repeat-call thresholds: same tool + same args. */
export const REPEAT_THRESHOLDS = {
  /** At this many repeats the caller should confirm before continuing. */
  confirmAt: 3,
  /** At this many repeats the call is hard-stopped. */
  stopAt: 5,
} as const;

/** Which budget was hit. */
export type SessionBudgetLimit = "toolCalls" | "outputBytes" | "wallMs" | "repeat";

/** Successful pre-flight: the call may proceed (and is counted). */
export interface BudgetOk {
  status: "ok";
  /** Session counters after counting this call. */
  toolCalls: number;
}

/** Advisory confirm (hard: false, call already counted) or hard stop (hard: true). */
export interface BudgetExceeded {
  status: "budget_exceeded";
  /** The ceiling that was hit. */
  limit: SessionBudgetLimit;
  /** True when the call is refused; false for the advisory confirm threshold. */
  hard: boolean;
  /** Repeat count, present only when `limit` is "repeat". */
  repeats?: number;
  /** Human-readable detail naming the limit and the counter. */
  detail: string;
}

/** Discriminated union the guard checks before running a tool. */
export type BudgetVerdict = BudgetOk | BudgetExceeded;

/** Counters for one session window. */
interface SessionCounters {
  toolCalls: number;
  outputBytes: number;
  startedAt: number;
  lastSeenAt: number;
  /** occurrences per (tool + canonical args) key */
  repeats: Map<string, number>;
}

/** Options for {@link SessionBudget.check}. */
export interface SessionCheckOptions {
  /** Injectable clock override: a wall-clock timestamp in ms instead of now(). */
  now?: number;
}

/** Overridable ceilings (tests tighten them; production uses defaults). */
export interface SessionBudgetCeilings {
  maxToolCalls?: number;
  maxOutputBytes?: number;
  wallMs?: number;
  confirmAt?: number;
  stopAt?: number;
}

/** Canonical repeat key: tool name plus the exact argument vector. */
export function repeatKey(tool: string, args: string[],): string {
  const serialized = safeJsonStringify(args,);
  return `${tool}::${serialized.ok ? serialized.value : String(args,)}`;
}

/** Construction options for {@link SessionBudget}. */
export interface SessionBudgetOptions {
  /** Overridable ceilings/thresholds (defaults from SESSION_BUDGET_DEFAULTS + REPEAT_THRESHOLDS). */
  ceilings?: SessionBudgetCeilings;
  /** Injectable clock (defaults to Date.now). */
  now?: () => number;
}

/**
 * In-memory per-session budget guard. One instance serves the process;
 * sessions are keyed by caller-supplied keys (userId:chatId upstream).
 */
export class SessionBudget {
  private readonly sessions = new Map<string, SessionCounters>();
  private readonly ceilings: Required<SessionBudgetCeilings>;
  private readonly now: () => number;

  constructor(options: SessionBudgetOptions = {},) {
    const ceilings = options.ceilings ?? {};
    this.now = options.now ?? Date.now;
    this.ceilings = {
      maxToolCalls: ceilings.maxToolCalls ?? SESSION_BUDGET_DEFAULTS.maxToolCalls,
      maxOutputBytes: ceilings.maxOutputBytes ?? SESSION_BUDGET_DEFAULTS.maxOutputBytes,
      wallMs: ceilings.wallMs ?? SESSION_BUDGET_DEFAULTS.wallMs,
      confirmAt: ceilings.confirmAt ?? REPEAT_THRESHOLDS.confirmAt,
      stopAt: ceilings.stopAt ?? REPEAT_THRESHOLDS.stopAt,
    };
  }

  /**
   * Pre-flight one tool call: enforces the session ceilings and the repeat
   * thresholds, then counts the call when it may proceed. A call that hits a
   * hard ceiling is NOT counted, and an over-window session stays blocked

   * until `reset()` (start a new session). At confirm-at-N the verdict is an
   * advisory `budget_exceeded` with `hard: false` (the caller surfaces a
   * confirmation and may proceed); past stop-at-M it is `hard: true`.
   * @param sessionKey - Stable per-session key (upstream: userId:chatId)
   * @param tool - Registered command name
   * @param args - Positional arguments
   * @param opts - Injectable clock override
   * @returns BudgetOk when the call may proceed, else BudgetExceeded
   */
  // eslint-disable-next-line local/options-object-params -- positional (sessionKey, tool, args, opts) mirrors the registry call shape.
  check(sessionKey: string, tool: string, args: string[], opts: SessionCheckOptions = {},): BudgetVerdict {
    const nowMs = opts.now ?? this.now();
    const session = this.sessionFor(sessionKey, nowMs,);

    if (nowMs - session.startedAt > this.ceilings.wallMs) {
      return exceeded(
        "wallMs",
        true,
        `session window exceeded (${nowMs - session.startedAt}ms > ${this.ceilings.wallMs}ms)`,
      );
    }

    if (session.toolCalls + 1 > this.ceilings.maxToolCalls) {
      return exceeded(
        "toolCalls",
        true,
        `${session.toolCalls} tool calls used (ceiling ${this.ceilings.maxToolCalls})`,
      );
    }

    const key = repeatKey(tool, args,);
    const repeats = (session.repeats.get(key,) ?? 0) + 1;

    if (repeats > this.ceilings.stopAt) {
      // Hard stop: the excess attempt is not counted.
      return exceeded("repeat", true, `/${tool} repeated ${repeats - 1} times with identical arguments`, repeats,);
    }

    session.toolCalls += 1;
    session.repeats.set(key, repeats,);
    session.lastSeenAt = nowMs;

    if (repeats >= this.ceilings.confirmAt) {
      // Confirm-at-N: advisory, the call itself is already counted.
      return exceeded("repeat", false, `/${tool} repeated ${repeats} times — confirm before continuing`, repeats,);
    }

    return { status: "ok", toolCalls: session.toolCalls, };
  }

  /**
   * Record handler output against the session's byte ceiling (call after the
   * handler ran; the NEXT check/probe reports the over-ceiling state).
   * @param sessionKey - Stable per-session key
   * @param bytes - Output bytes produced by the handler
   * @param opts - Injectable clock override
   */
  // eslint-disable-next-line local/options-object-params -- positional (sessionKey, bytes, opts) mirrors check().
  recordOutput(sessionKey: string, bytes: number, opts: SessionCheckOptions = {},): void {
    const nowMs = opts.now ?? this.now();
    const session = this.sessions.get(sessionKey,);
    if (!session) { return; }
    session.outputBytes += Math.max(0, bytes,);
    session.lastSeenAt = nowMs;
  }

  /** Post-run ceiling probe: reports which limit, if any, is now over. */
  probe(sessionKey: string, opts: SessionCheckOptions = {},): BudgetExceeded | null {
    const nowMs = opts.now ?? this.now();
    const session = this.sessions.get(sessionKey,);
    if (!session) { return null; }
    if (session.outputBytes > this.ceilings.maxOutputBytes) {
      return exceeded(
        "outputBytes",
        true,
        `${session.outputBytes} output bytes (ceiling ${this.ceilings.maxOutputBytes})`,
      );
    }

    if (nowMs - session.startedAt > this.ceilings.wallMs) {
      return exceeded(
        "wallMs",
        true,
        `session window exceeded (${nowMs - session.startedAt}ms > ${this.ceilings.wallMs}ms)`,
      );
    }

    return null;
  }

  /** Forget one session (chat close, explicit reset). */
  reset(sessionKey: string,): void {
    this.sessions.delete(sessionKey,);
  }

  /** Drop sessions idle beyond the wall-time window. */
  prune(): void {
    const nowMs = this.now();
    for (const [key, session,] of this.sessions) {
      if (nowMs - session.lastSeenAt > this.ceilings.wallMs) { this.sessions.delete(key,); }
    }
  }

  private sessionFor(sessionKey: string, nowMs: number,): SessionCounters {
    const existing = this.sessions.get(sessionKey,);
    if (existing) {
      // An expired session is NOT silently renewed: the wall ceiling in
      // `check` reports it and only `reset()` starts a new window.
      existing.lastSeenAt = nowMs;
      return existing;
    }

    const fresh: SessionCounters = {
      toolCalls: 0,
      outputBytes: 0,
      startedAt: nowMs,
      lastSeenAt: nowMs,
      repeats: new Map(),
    };

    this.sessions.set(sessionKey, fresh,);
    return fresh;
  }
}

function exceeded(limit: SessionBudgetLimit, hard: boolean, detail: string, repeats?: number,): BudgetExceeded {
  return repeats === undefined
    ? { status: "budget_exceeded", limit, hard, detail, }
    : { status: "budget_exceeded", limit, hard, detail, repeats, };
}

/** Process-wide guard instance (the guard pipeline's default seam). */
export const sessionBudget = new SessionBudget();
