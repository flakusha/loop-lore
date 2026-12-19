// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/llm/resource-manager-types.ts — interfaces & types for the per-provider
// scheduler. Kept in its own file so `resource-manager.ts` stays under the
// 250-line ceiling enforced by the size-strict CI gate.

import type { InternalHandle, } from "./internal-handle";

/** Numeric priority (lower = more urgent). */
export type Priority = number;

/** Built-in priority buckets. */
export const PriorityLevel = {
  High: 0,
  Normal: 100,
  Low: 200,
} as const;
/** */
export type PriorityLevel = (typeof PriorityLevel)[keyof typeof PriorityLevel];

/** */
export interface ScheduledRequest<T,> {
  readonly id: string;
  readonly provider: string;
  /** Lower = more urgent. */
  readonly priority: Priority;
  /**
   * The work to perform once a slot is acquired. `signal` aborts when the
   * request is cancelled, its provider is forgotten, or the run deadline
   * expires; callers should forward it to the provider call.
   */
  readonly run: (signal: AbortSignal,) => Promise<T>;
}

/** */
export interface ScheduleHandle<T,> {
  /** Caller-defined id. */
  readonly id: string;
  readonly result: Promise<T>;
  /**
   * Cancel a pending or in-flight request. If still queued, removes it
   * from the queue; if running, aborts the run signal and rejects so the
   * awaiter unwinds.
   */
  cancel(reason?: string,): void;
  readonly state: ScheduleState;
}

/** */
export type ScheduleState = "queued" | "running" | "complete" | "cancelled";

/**
 * Deadline for one provider run. A run that outlasts it rejects the handle
 * and reclaims the slot, so a hung backend cannot pin the provider forever.
 * Matches the repo provider-call ceiling (anthropic/comfyui: 5 minutes).
 */
export const DEFAULT_RUN_TIMEOUT_MS = 300_000;

/** */
export interface ResourceManagerOptions {
  /** Per-provider slot caps. Falls back to `defaultMax` when unlisted. */
  providerMax?: Record<string, number>;
  /** Fallback slot cap for providers without an entry in `providerMax`. */
  defaultMax?: number;
  /** Deadline for one provider run in ms. Defaults to {@link DEFAULT_RUN_TIMEOUT_MS}. */
  runTimeoutMs?: number;
}

/** Upper bound (ms) on a single scheduled request's run(). */
export const SCHEDULED_REQUEST_RUN_TIMEOUT_MS = 60_000;
/** */
export interface QueueEntry {
  key: number;
  handle: InternalHandle<unknown>;
}

/**
 * Bound a scheduled request's run() with AbortSignal.timeout.
 * @param run - the work to perform
 * @param ms - timeout in ms
 * @returns the run result, or rejects on timeout
 */
export async function runWithTimeout<T,>(run: () => Promise<T>, ms: number,): Promise<T> {
  const signal = AbortSignal.timeout(ms,);
  const { promise, reject, } = Promise.withResolvers<never>();
  signal.addEventListener("abort", () => reject(new Error("scheduled request timed out",),), { once: true, },);
  return Promise.race([run(), promise,],);
}
