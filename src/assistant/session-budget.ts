// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/assistant/session-budget.ts
//
// Per-session budget + repeat-call loop guard for assistant tool calls.
//
// Sits ON TOP of the per-tool `ToolLimits` (src/assistant/capabilities.ts):
// per-tool limits bound ONE call, this module bounds a whole session
// (max tool calls, max output bytes) over a rolling wall-time window, and
// detects repeated identical calls (same tool + same args) for agent-origin
// calls: confirm-at-N, hard-stop-at-M.
//
// In-memory only — no DB. Counters live for one window (SESSION_BUDGET_DEFAULTS.wallMs);
// when the window elapses the counters roll and the session starts fresh.
// Sessions idle past the window are pruned lazily: every check self-triggers a
// prune sweep at most once per PRUNE_INTERVAL_MS, so no external timer is needed.
// All time flows through an injectable `now` seam so tests are deterministic.

/** Budget ceilings for one assistant session (defaults, constants on purpose). */
import { safeJsonStringify, } from "../utils";

export const SESSION_BUDGET_DEFAULTS = {
  /** Max tool calls in one session window. */
  maxToolCalls: 200,
  /** Max cumulative handler output bytes in one session window. */
  maxOutputBytes: 4_000_000,
  /** Window length: counters roll when `now - startedAt` exceeds this. */
  wallMs: 15 * 60_000,
} as const;

/** Repeat-call thresholds: same tool + same args (agent-origin calls only). */
export const REPEAT_THRESHOLDS = {
  /** At this many identical calls the verdict is an advisory confirm. */
  confirmAt: 3,
  /** Past this many identical calls the verdict is a hard stop. */
  stopAt: 5,
} as const;

/** How often `check` self-triggers a prune sweep (ms). */
export const PRUNE_INTERVAL_MS = 60_000;

/** Which budget was hit. */
export type SessionBudgetLimit = "toolCalls" | "outputBytes" | "repeat";

/** Successful pre-flight: the call may proceed (and is counted). */
export interface BudgetOk {
  status: "ok";
  /** Session tool-call count including this call. */
  toolCalls: number;
}

/** Advisory confirm (hard: false, call already counted) or hard stop (hard: true). */
export interface BudgetExceeded {
  status: "budget_exceeded";
  /** Which ceiling/threshold was hit. */
  limit: SessionBudgetLimit;
  /** Human-readable detail for the caller's message. */
  detail: string;
  /** Occurrences per (tool + canonical args) key — repeat verdicts only. */
  repeats?: number;
  /** Advisory confirm (`false`, call already counted) or hard stop (`true`). */
  hard: boolean;
}

/** Discriminated union the guard checks before running a tool. */
export type BudgetVerdict = BudgetOk | BudgetExceeded;

/** Counters for one session window. */
interface SessionCounters {
  toolCalls: number;
  outputBytes: number;
  /** Window start: rolls to nowMs when the window elapses. */
  startedAt: number;
  lastSeenAt: number;
  /** occurrences per (tool + canonical args) key */
  repeats: Map<string, number>;
}

/** One guarded call for {@link SessionBudget.check}. */
export interface SessionCallOptions {
  /** Registered command name. */
  tool: string;
  /** Positional arguments. */
  args: string[];
  /** Injectable clock override: wall-clock timestamp in ms instead of now(). */
  now?: number;
  /**
   * Count identical-call repeats for this call (default true). The pipeline
   * passes false for slash-command origin: a human rolling `/roll 1d6` six
   * times is normal usage, an agent loop is not.
   */
  countRepeats?: boolean;
}

/** Handler output for {@link SessionBudget.recordOutput}. */
export interface SessionOutputOptions {
  /** Output bytes produced by the handler. */
  bytes: number;
  /** Injectable clock override: wall-clock timestamp in ms instead of now(). */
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
  /** Timestamp of the last self-triggered prune sweep. */
  private lastPruneAt = 0;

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
   * Pre-flight one tool call: rolls the session window when it has elapsed,
   * enforces the ceilings and (for repeat-counting calls) the repeat
   * thresholds, then counts the call when it may proceed. A call that hits a
   * hard ceiling is NOT counted and the session stays refused until the
   * window rolls (`reset()` rolls it early). At confirm-at-N the verdict is
   * an advisory `budget_exceeded` with `hard: false` (the caller surfaces a
   * confirmation and may proceed); past stop-at-M it is `hard: true`.
   * @param sessionKey - Stable per-session key (upstream: userId:chatId)
   * @param call - The call to pre-flight
   * @returns BudgetOk when the call may proceed, else BudgetExceeded
   */
  check(sessionKey: string, call: SessionCallOptions,): BudgetVerdict {
    const nowMs = call.now ?? this.now();

    // Lazy prune: at most one sweep per PRUNE_INTERVAL_MS, driven by the
    // same clock as everything else so tests stay deterministic.
    if (nowMs - this.lastPruneAt >= PRUNE_INTERVAL_MS) {
      this.lastPruneAt = nowMs;
      this.prune(nowMs,);
    }

    const session = this.sessionFor(sessionKey, nowMs,);

    if (session.toolCalls + 1 > this.ceilings.maxToolCalls) {
      return exceeded(
        "toolCalls",
        true,
        `${session.toolCalls} tool calls used (ceiling ${this.ceilings.maxToolCalls})`,
      );
    }

    // Over the byte ceiling inside the window: refused hard and uncounted,
    // until the window rolls (same semantics as the tool-call ceiling).
    if (session.outputBytes > this.ceilings.maxOutputBytes) {
      return exceeded(
        "outputBytes",
        true,
        `${session.outputBytes} output bytes (ceiling ${this.ceilings.maxOutputBytes})`,
      );
    }

    const key = repeatKey(call.tool, call.args,);
    const repeats = (session.repeats.get(key,) ?? 0) + 1;

    if ((call.countRepeats ?? true) && repeats > this.ceilings.stopAt) {
      // Hard stop: the excess attempt is not counted.
      return exceeded("repeat", true, `/${call.tool} repeated ${repeats - 1} times with identical arguments`, repeats,);
    }

    session.toolCalls += 1;
    if (call.countRepeats ?? true) {
      session.repeats.set(key, repeats,);
    }

    if ((call.countRepeats ?? true) && repeats >= this.ceilings.confirmAt) {
      // Confirm-at-N: advisory, the call itself is already counted.
      return exceeded("repeat", false, `/${call.tool} repeated ${repeats} times — confirm before continuing`, repeats,);
    }

    return { status: "ok", toolCalls: session.toolCalls, };
  }

  /**
   * Record handler output against the session's byte ceiling (call after the
   * handler ran; the NEXT check/probe reports the over-ceiling state).
   * @param sessionKey - Stable per-session key
   * @param output - Output bytes produced by the handler
   */
  recordOutput(sessionKey: string, output: SessionOutputOptions,): void {
    const nowMs = output.now ?? this.now();
    const session = this.sessions.get(sessionKey,);
    if (!session) { return; }
    session.outputBytes += Math.max(0, output.bytes,);
    session.lastSeenAt = nowMs;
  }

  /** Post-run ceiling probe: reports which limit, if any, is now over. */
  probe(sessionKey: string,): BudgetExceeded | null {
    const session = this.sessions.get(sessionKey,);
    if (!session) { return null; }
    if (session.outputBytes > this.ceilings.maxOutputBytes) {
      return exceeded(
        "outputBytes",
        true,
        `${session.outputBytes} output bytes (ceiling ${this.ceilings.maxOutputBytes})`,
      );
    }

    return null;
  }

  /**
   * Number of live sessions (read-only observability seam; tests assert
   * pruning on it instead of inferring from fresh-window verdicts).
   */
  get sessionCount(): number {
    return this.sessions.size;
  }

  /** Forget one session (chat close, explicit reset). */
  reset(sessionKey: string,): void {
    this.sessions.delete(sessionKey,);
  }

  /**
   * Drop sessions idle past one window. Driven by the injected clock.
   * @param nowMs - Current timestamp (defaults to the instance clock)
   */
  prune(nowMs: number = this.now(),): void {
    for (const [key, session,] of this.sessions) {
      if (nowMs - session.lastSeenAt > this.ceilings.wallMs) { this.sessions.delete(key,); }
    }
  }

  /**
   * Return the session's counters, rolling the window when it has elapsed.
   * Rolling (not refusing) is the point: `wallMs` bounds how long the
   * counters accumulate, not how long the session may live. A session that
   * hit a ceiling inside its window therefore stays refused until the
   * window rolls, and `reset()` is the explicit early roll.
   * @param sessionKey - Stable per-session key
   * @param nowMs - Current timestamp
   * @returns The live (possibly rolled) counters
   */
  private sessionFor(sessionKey: string, nowMs: number,): SessionCounters {
    const existing = this.sessions.get(sessionKey,);
    if (existing) {
      if (nowMs - existing.startedAt > this.ceilings.wallMs) {
        // Window elapsed: roll it. `reset()` is the explicit early roll.
        existing.startedAt = nowMs;
        existing.toolCalls = 0;
        existing.outputBytes = 0;
        existing.repeats.clear();
      }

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

/**
 * Build the structured `budget_exceeded` verdict.
 * @param limit - Which budget was hit
 * @param hard - Whether the call is stopped (true) or advisory-flagged (false)
 * @param detail - Human-readable reason
 * @param repeats - Repeat count for repeat verdicts
 * @returns The structured verdict
 */
function exceeded(limit: SessionBudgetLimit, hard: boolean, detail: string, repeats?: number,): BudgetExceeded {
  return repeats === undefined
    ? { status: "budget_exceeded", limit, hard, detail, }
    : { status: "budget_exceeded", limit, hard, detail, repeats, };
}

/** Process-wide guard instance (the guard pipeline's default seam). */
export const sessionBudget = new SessionBudget();
