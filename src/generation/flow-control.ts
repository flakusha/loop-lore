// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 330

/**
 * Generation flow regulation: tiered concurrency semaphore + opt-in
 * request-rate budget over the cancellation-tracker registry.
 *
 * Concurrency is reject-fast by default (409) — the UI renders a disabled
 * state instead of a spinner. The gate runs BEFORE `hasInFlightGeneration`
 * so a regulated request creates no attempt row and no in-memory entry.
 * Per scope, `generation.limits.queueHold` switches reject-fast to a
 * bounded hold: the gate waits up to `queueTimeoutMs` for a slot, then
 * refuses. Request-rate limiting is DISABLED by default (`maxRequests: 0`)
 * because the shared v1 governance guard already caps authenticated callers
 * (`generationPolicy`: 20/min + burst 5, per user) — enabling it here would
 * double-consume the same request budget. Turn it on only for IP-keyed
 * cover on surfaces the guard skips (it keys per-user with per-IP fallback).
 *
 * Single-process in-memory state, same invariant as the auth limiters —
 * see routes/auth/shared.ts. Concurrency counts come from the existing
 * cancellation-tracker maps (no parallel bookkeeping to drift).
 */
import type { Config, } from "../config/schema";
import {
  createRateLimiter,
  type RateLimiter,
  rateLimitHeaders,
  type RateLimitResult,
} from "../middleware/rate-limit";
import { ErrorCode, HttpStatus, jsonError, } from "../routes/http-utils";
import { activeGenerations, chatToAttempt, } from "./cancellation-tracker/state";

/** Resolved regulation policy for one gate evaluation. */
export interface FlowControlPolicy {
  maxConcurrentGlobal: number;
  maxConcurrentPerChat: number;
  /**
   * Max simultaneous tracked generations owned by the caller (tracker
   * `actorId === userId` — the same invariant
   * GET /api/v1/generation/active/me counts on). Undefined/0 = unbounded.
   */
  maxConcurrentPerUser?: number;
}

/** Defaults mirror GENERATION_FLOW_CONTROL_DEFAULTS (config may override). */
export const FLOW_CONTROL_DEFAULTS: FlowControlPolicy = {
  maxConcurrentGlobal: 0,
  maxConcurrentPerChat: 0,
};

/**
 * Resolve the active policy: config `generation.flowControl` over defaults.
 * Zero/negative reads as unbounded (matches the documented 0 = no limit).
 * @param config
 * @returns the effective policy
 */
export function resolveFlowPolicy(config?: Config,): FlowControlPolicy {
  const fc = config?.generation?.flowControl;
  return {
    maxConcurrentGlobal: fc?.maxConcurrentGlobal ?? FLOW_CONTROL_DEFAULTS.maxConcurrentGlobal,
    maxConcurrentPerChat: fc?.maxConcurrentPerChat ?? FLOW_CONTROL_DEFAULTS.maxConcurrentPerChat,
  };
}

/**
 * Concurrency gate off the live tracker maps. Zero/negative caps pass;
 * otherwise a full house refuses with the contended scope for the message.
 * @param chatId
 * @param policy
 * @returns null when a slot is free, else the contended scope
 */
/** Scope that refused a generation — global, chat, or user tier. */
export type ContendedScope = "global" | "chat" | "user";

/**
 * Thrown by `startGenerationTracking` when the synchronous claim-time
 * concurrency re-check finds the house full. Carries the contended scope
 * and its cap so the route can render the standard 409 rejection.
 */
export class ConcurrencyLimitError extends Error {
  constructor(
    public readonly scope: ContendedScope,
    public readonly limit: number,
  ) {
    super(`Generation concurrency limit reached (${scope})`,);
    this.name = "ConcurrencyLimitError";
  }
}

/**
 * Configured cap for one scope.
 * @param scope
 * @param policy
 * @returns the cap (0 = unbounded)
 */
export function limitForScope(scope: ContendedScope, policy: FlowControlPolicy,): number {
  switch (scope) {
    case "global":
      return policy.maxConcurrentGlobal;
    case "chat":
      return policy.maxConcurrentPerChat ?? 0;
    case "user":
      return policy.maxConcurrentPerUser ?? 0;
  }
}

/**
 * Concurrency gate off the live tracker maps. Zero/negative caps pass;
 * otherwise a full house refuses with the contended scope for the message.
 * @param chatId
 * @param policy
 * @param userId - caller for the per-user tier; skipped when undefined
 * @returns null when a slot is free, else the contended scope
 */
export function gateConcurrency(
  chatId: string,
  policy: FlowControlPolicy,
  userId?: string,
  excludeAttemptId?: string,
): ContendedScope | null {
  const excluded = excludeAttemptId !== undefined && activeGenerations.has(excludeAttemptId,) ? 1 : 0;
  if (policy.maxConcurrentGlobal > 0 && activeGenerations.size - excluded >= policy.maxConcurrentGlobal) {
    return "global";
  }

  if (
    (policy.maxConcurrentPerChat ?? 0) > 0 &&
    countInChat(chatId, excludeAttemptId,) >= (policy.maxConcurrentPerChat ?? 0)
  ) {
    return "chat";
  }

  const perUser = policy.maxConcurrentPerUser ?? 0;
  if (userId !== undefined && perUser > 0 && countForUser(userId, excludeAttemptId,) >= perUser) {
    return "user";
  }

  return null;
}

/**
 * Live generations tracked for one chat.
 * @param chatId
 * @returns the in-chat active count
 */
function countInChat(chatId: string, excludeAttemptId?: string,): number {
  let inChat = 0;
  for (const attemptId of chatToAttempt.values()) {
    if (attemptId === excludeAttemptId) { continue; }
    if (activeGenerations.has(attemptId,)) {
      const entry = activeGenerations.get(attemptId,);
      if (entry?.chatId === chatId) { inChat += 1; }
    }
  }

  return inChat;
}

/**
 * Live generations owned by one caller (`actorId === userId`).
 * @param userId
 * @returns the caller-owned active count
 */
function countForUser(userId: string, excludeAttemptId?: string,): number {
  let inUser = 0;
  for (const entry of activeGenerations.values()) {
    if (entry.attemptId === excludeAttemptId) { continue; }
    if (entry.actorId === userId) { inUser += 1; }
  }

  return inUser;
}
// ── Unified limits policy (generation.limits) ────────────────────

/** Per-scope queue-hold flags: wait for a slot instead of reject-fast. */
export interface QueueHoldPolicy {
  global: boolean;
  perChat: boolean;
  perUser: boolean;
}

/** Sliding-window request-rate budget for one gate evaluation. */
export interface RequestRatePolicy {
  windowMs: number;
  maxRequests: number;
}

/** Resolved `generation.limits` for one gate evaluation. */
export interface LimitsPolicy extends FlowControlPolicy {
  maxConcurrentPerUser: number;
  requestRate: RequestRatePolicy;
  queueHold: QueueHoldPolicy;
  queueTimeoutMs: number;
}

/** Defaults mirror GENERATION_LIMITS_DEFAULTS (config may override). */
export const LIMITS_DEFAULTS: LimitsPolicy = {
  maxConcurrentGlobal: 0,
  maxConcurrentPerChat: 0,
  maxConcurrentPerUser: 0,
  requestRate: { windowMs: 60_000, maxRequests: 0, },
  queueHold: { global: false, perChat: false, perUser: false, },
  queueTimeoutMs: 5_000,
};

/**
 * Resolve the active limits: `generation.limits` wins per-field, unset
 * concurrency caps fall back to legacy `generation.flowControl` so existing
 * configs keep working. Zero/negative reads as unbounded.
 * @param config
 * @returns the effective limits
 */
export function resolveLimitsPolicy(config?: Config,): LimitsPolicy {
  const limits = config?.generation?.limits;
  const fc = config?.generation?.flowControl;
  return {
    maxConcurrentGlobal: limits?.maxConcurrentGlobal ?? fc?.maxConcurrentGlobal ?? LIMITS_DEFAULTS.maxConcurrentGlobal,
    maxConcurrentPerChat: limits?.maxConcurrentPerChat ?? fc?.maxConcurrentPerChat ??
      LIMITS_DEFAULTS.maxConcurrentPerChat,
    maxConcurrentPerUser: limits?.maxConcurrentPerUser ?? LIMITS_DEFAULTS.maxConcurrentPerUser,
    requestRate: {
      windowMs: limits?.requestRate?.windowMs ?? LIMITS_DEFAULTS.requestRate.windowMs,
      maxRequests: limits?.requestRate?.maxRequests ?? LIMITS_DEFAULTS.requestRate.maxRequests,
    },
    queueHold: {
      global: limits?.queueHold?.global ?? false,
      perChat: limits?.queueHold?.perChat ?? false,
      perUser: limits?.queueHold?.perUser ?? false,
    },
    queueTimeoutMs: limits?.queueTimeoutMs ?? LIMITS_DEFAULTS.queueTimeoutMs,
  };
}

// ── Queue-hold acquire ───────────────────────────────────────────

/** Re-check cadence while a held request waits for a slot. */
const HOLD_POLL_MS = 25;

/**
 * Whether the contended scope holds (waits) instead of refusing fast.
 * @param scope - the contended scope
 * @param policy - the resolved limits
 * @returns true when this scope waits for a slot
 */
export function holdForScope(scope: ContendedScope, policy: LimitsPolicy,): boolean {
  switch (scope) {
    case "global":
      return policy.queueHold.global;
    case "chat":
      return policy.queueHold.perChat;
    case "user":
      return policy.queueHold.perUser;
  }
}

/**
 * Admit-or-wait concurrency acquire. Reject-fast scopes (and non-positive
 * timeouts) return after one gate check; held scopes re-check until a slot
 * frees or `queueTimeoutMs` elapses.
 * @param chatId
 * @param userId - caller for the per-user tier; skipped when undefined
 * @param policy - the resolved limits
 * @returns null when admitted, else the contended scope
 */
export async function acquireConcurrency(
  { chatId, userId, policy, }: { chatId: string; userId?: string; policy: LimitsPolicy },
): Promise<ContendedScope | null> {
  const contended = gateConcurrency(chatId, policy, userId,);
  if (contended === null) { return null; }
  if (!holdForScope(contended, policy,) || policy.queueTimeoutMs <= 0) { return contended; }

  const deadline = Date.now() + policy.queueTimeoutMs;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) { break; }
    const { promise, resolve, } = Promise.withResolvers<void>();
    setTimeout(resolve, Math.min(HOLD_POLL_MS, remaining,),);
    await promise;
    if (gateConcurrency(chatId, policy, userId,) === null) { return null; }
  }

  return gateConcurrency(chatId, policy, userId,);
}

// ── Request-rate gate (createRateLimiter reuse) ─────────────────

/** Which key the request-rate budget was charged to. */
export type RequestRateScope = "user" | "ip";

/** Outcome of one request-rate gate evaluation. */
export interface RequestRateGate {
  allowed: boolean;
  scope: RequestRateScope;
  result: RateLimitResult;
}

/**
 * Production limiter cache, keyed by policy signature — one instance per
 * distinct (windowMs, maxRequests) so per-request construction never leaks
 * prune timers. Tests inject their own instance per file so parallel files
 * never share buckets (same rule as routes/auth/shared.ts).
 */
const requestLimiters = new Map<string, RateLimiter>();

/**
 * Production request-rate limiter for a policy signature (cached).
 * @param windowMs
 * @param maxRequests
 * @returns the shared limiter for this signature
 */
export function getGenerationRequestLimiter(windowMs: number, maxRequests: number,): RateLimiter {
  const key = `${windowMs}:${maxRequests}`;
  let limiter = requestLimiters.get(key,);
  if (!limiter) {
    limiter = createRateLimiter({ windowMs, maxRequests, },);
    requestLimiters.set(key, limiter,);
  }

  return limiter;
}

/**
 * Destroy cached production limiters (shutdown / test isolation).
 * @returns {void}
 */
export function destroyGenerationRequestLimiters(): void {
  for (const limiter of requestLimiters.values()) { limiter.destroy(); }
  requestLimiters.clear();
}

/**
 * Sliding-window request-rate gate reusing `createRateLimiter`, keyed
 * per-user with per-IP fallback. Disabled (null) when `maxRequests` is not
 * positive, or when neither a user nor an IP is known.
 * @param userId - caller identity; wins over clientIp when present
 * @param clientIp - fallback key for callers without identity
 * @param windowMs
 * @param maxRequests - 0/negative disables the gate
 * @param limiter - test seam; defaults to the cached production limiter
 * @returns null when the gate is off, else the allow/deny verdict
 */
export function gateRequestRate(
  { userId, clientIp, windowMs, maxRequests, limiter, }: {
    userId?: string;
    clientIp?: string;
    windowMs: number;
    maxRequests: number;
    limiter?: RateLimiter;
  },
): RequestRateGate | null {
  if (maxRequests <= 0 || windowMs <= 0) { return null; }
  const scope: RequestRateScope | null = userId !== undefined
    ? "user"
    : clientIp !== undefined
    ? "ip"
    : null;

  if (scope === null) { return null; }

  const active = limiter ?? getGenerationRequestLimiter(windowMs, maxRequests,);
  const key = scope === "user" ? `generation-request:user:${userId}` : `generation-request:ip:${clientIp}`;
  const result = active.consume(key,);
  return { allowed: result.allowed, scope, result, };
}

// ── Structured rejections ────────────────────────────────────────

/** User-facing capacity fragment per contended scope. */
const SCOPE_MESSAGE: Record<ContendedScope, string> = {
  global: "server is at capacity",
  chat: "chat is at capacity",
  user: "user is at capacity",
};

/**
 * 409 concurrency refusal with a structured body (scope + limit) for the
 * UI disabled-state. Message text matches the legacy
 * `validateGenerateRequest` wording for the global/chat tiers.
 * @param scope - the contended scope
 * @param limit - the cap that refused
 * @returns the 409 response
 */
export function concurrencyRejection(scope: ContendedScope, limit: number,): Response {
  return jsonError({
    message: `Generation ${SCOPE_MESSAGE[scope]} - try again later`,
    status: HttpStatus.Conflict,
    code: ErrorCode.Conflict,
    data: { scope, limit, },
  },);
}

/**
 * 429 request-rate refusal: shared JSON error envelope plus the
 * `X-RateLimit-*` trio and `Retry-After` via `rateLimitHeaders`.
 * @param gate - the denying gate verdict
 * @returns the 429 response carrying the rate-limit headers
 */
export function rateLimitRejection(gate: RequestRateGate,): Response {
  const headers = rateLimitHeaders(gate.result, gate.result.resetSec,);
  const body = jsonError({
    message: "Generation request rate exceeded - try again later",
    status: HttpStatus.TooManyRequests,
    code: ErrorCode.TooManyRequests,
    data: { scope: gate.scope, limit: gate.result.limit, retryAfterSec: gate.result.resetSec, },
  },);

  const merged = new Headers(body.headers,);
  for (const [name, value,] of Object.entries(headers,)) { merged.set(name, value,); }

  return new Response(body.body, { status: body.status, headers: merged, },);
}
