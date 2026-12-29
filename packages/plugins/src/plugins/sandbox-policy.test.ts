// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct behavioural tests for per-call sandbox limit resolution.
 *
 * RESOURCE CONTRACT (parallel-safe): restores process-wide quota defaults in
 * afterEach; no DB, no network, no fs, no subprocesses.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import {
  DEFAULT_SANDBOX_QUOTAS,
  getSandboxQuotas,
  resolveSandboxCallLimits,
  setSandboxQuotas,
} from "./sandbox-policy";

const initialQuotas = getSandboxQuotas();

afterEach(() => {
  setSandboxQuotas(initialQuotas,);
},);

describe("resolveSandboxCallLimits", () => {
  test("uses active default quotas and clamps an excessive timeout", () => {
    setSandboxQuotas();
    expect(resolveSandboxCallLimits(undefined, 60_000,),).toEqual({
      quotas: DEFAULT_SANDBOX_QUOTAS,
      timeoutMs: DEFAULT_SANDBOX_QUOTAS.maxTimeoutMs,
    },);
    expect(resolveSandboxCallLimits(undefined, 30_000,).timeoutMs,).toBe(30_000,);
    expect(resolveSandboxCallLimits(undefined, 1,).timeoutMs,).toBe(1,);
  });

  test("falls back to the default timeout for zero, negative, NaN and infinite requests", () => {
    setSandboxQuotas();
    for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY,]) {
      expect(resolveSandboxCallLimits(undefined, timeoutMs,).timeoutMs,).toBe(30_000,);
    }
  });

  test("floors fractional positive timeouts", () => {
    expect(resolveSandboxCallLimits(undefined, 12.9,).timeoutMs,).toBe(12,);
  });

  test("applies per-call overrides on top of active process-wide quotas", () => {
    setSandboxQuotas({ maxStdoutBytes: 2048, maxRpcCalls: 10, maxTimeoutMs: 8_000, },);
    const limits = resolveSandboxCallLimits({ maxStdoutBytes: 512, }, 9_000,);
    expect(limits.quotas,).toEqual({ ...getSandboxQuotas(), maxStdoutBytes: 512, },);
    expect(limits.timeoutMs,).toBe(8_000,);
  });

  test("falls back to active quotas for non-positive and non-finite overrides", () => {
    setSandboxQuotas({ maxRpcCalls: 10, maxConcurrentCalls: 3, maxTimeoutMs: 7_000, },);
    const limits = resolveSandboxCallLimits({
      maxRpcCalls: 0,
      maxConcurrentCalls: -2,
      maxTimeoutMs: Number.NaN,
    }, 5_000,);
    expect(limits.quotas,).toEqual(getSandboxQuotas(),);
    expect(limits.timeoutMs,).toBe(5_000,);
  });

  test("caps the timeout with the resolved per-call maxTimeoutMs when lower", () => {
    setSandboxQuotas({ maxTimeoutMs: 20_000, },);
    const limits = resolveSandboxCallLimits({ maxTimeoutMs: 4_000, }, 15_000,);
    expect(limits.quotas.maxTimeoutMs,).toBe(4_000,);
    expect(limits.timeoutMs,).toBe(4_000,);
  });

  test("allows a longer timeout when the resolved per-call maxTimeoutMs is higher", () => {
    setSandboxQuotas({ maxTimeoutMs: 5_000, },);
    const limits = resolveSandboxCallLimits({ maxTimeoutMs: 45_000, }, 40_000,);
    expect(limits.quotas.maxTimeoutMs,).toBe(45_000,);
    expect(limits.timeoutMs,).toBe(40_000,);
  });

  test("floors fractional positive quota overrides", () => {
    const limits = resolveSandboxCallLimits({ maxRpcCalls: 5.9, maxStdoutBytes: 100.7, }, 1,);
    expect(limits.quotas.maxRpcCalls,).toBe(5,);
    expect(limits.quotas.maxStdoutBytes,).toBe(100,);
  });

  test("does not mutate process-wide quotas when resolving per-call limits", () => {
    setSandboxQuotas({ maxRpcCalls: 12, },);
    const before = getSandboxQuotas();
    const limits = resolveSandboxCallLimits({ maxRpcCalls: 2, maxStdoutBytes: 1, }, 1,);
    expect(limits.quotas,).not.toBe(before,);
    expect(getSandboxQuotas(),).toBe(before,);
    expect(getSandboxQuotas().maxRpcCalls,).toBe(12,);
    expect(DEFAULT_SANDBOX_QUOTAS.maxRpcCalls,).toBe(64,);
  });
});
