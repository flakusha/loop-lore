// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Slice 8 shared token ledger: (provider, model) accounting with instance
 * vs per-user (BYO) pools, quota-report folding, and AUTO-routing exclusion
 * of instance-pool-exhausted candidates. Shared-ledger tests use unique
 * provider/user keys so suites sharing the process cannot pollute each other.
 */
import { afterAll, describe, expect, test, } from "bun:test";
import { loadConfig, } from "../../config/load";
import { createLogger, setGlobalLogger, } from "../../logger";
import type { Config, } from "../../config/schema";
import type { ProviderInstanceConfig, } from "../../config/schema/providers";
import { MockLLMProvider, } from "../../test-utils/mock-provider";
import { callWithFailover, } from "../providers/call-with-failover";
import {
  buildFailoverList,
  registerProvider,
  unregisterProvider,
} from "../providers/registry";
import type { GenerateRequest, } from "../providers/types";
import { AUTO_GEN, } from "./task-signal";
import {
  INSTANCE_POOL,
  sharedTokenLedger,
  TokenLedger,
} from "./token-ledger";

const EX_A = "ledger-ex-a";
const EX_B = "ledger-ex-b";
const BYO_PROVIDER = "ledger-byo-provider";
const BYO_USER = "ledger-user-1";
const SUB_PROVIDER = "ledger-sub-provider";
const SUB_USER = "ledger-sub-user";
function instance(name: string,): ProviderInstanceConfig {
  return {
    name,
    label: name,
    baseUrl: "https://api.example.com/v1",
    apiKey: "test-key",
    model: "m1",
    timeout: 1000,
    retries: 0,
    allowUserApiKey: true,
    models: {},
  };
}

function makeConfig(): Config {
  setGlobalLogger(createLogger({ level: "error", },),);
  return {
    ...loadConfig(),
    generation: {
      providers: { openaiCompatible: [instance(EX_A,), instance(EX_B,),], },
      defaultProvider: EX_A,
      defaultModels: { [EX_A]: "model-a", [EX_B]: "model-b", },
    },
  } as unknown as Config;
}

function exhaustInstanceAB(): void {
  sharedTokenLedger.applyUsageReports({
    scope: INSTANCE_POOL,
    provider: EX_A,
    model: "model-a",
    reports: [{ status: "exhausted", resetsAt: new Date(Date.now() + 3_600_000,).toISOString(), },],
  },);
}

describe("shared token ledger", () => {
  afterAll(() => {
    unregisterProvider(EX_A,);
    unregisterProvider(EX_B,);
    unregisterProvider(BYO_PROVIDER,);
  },);

  test("quota report folds into ledger and expires at reset", () => {
    let now = 1_700_000_000_000;
    const ledger = new TokenLedger(() => now);
    const probe = { scope: INSTANCE_POOL, provider: "p", model: "m", };
    expect(ledger.isExhausted(probe,),).toBe(false,);

    const resetAt = new Date(now + 60_000,).toISOString();
    ledger.applyUsageReports({ ...probe, reports: [{ status: "exhausted", resetsAt: resetAt, },], },);
    ledger.record({ ...probe, tokens: 42, },);
    expect(ledger.isExhausted(probe,),).toBe(true,);
    expect(ledger.snapshot(INSTANCE_POOL,)[0]?.quotaResetAt,).toBe(now + 60_000,);
    expect(ledger.snapshot(INSTANCE_POOL,)[0]?.tokensInDay,).toBe(42,);

    now += 60_001;
    expect(ledger.isExhausted(probe,),).toBe(false,);
    expect(ledger.snapshot(INSTANCE_POOL,)[0]?.quotaResetAt,).toBeNull();
  });

  test("remainingTokens reports cap headroom and unbounded without a cap", () => {
    const ledger = new TokenLedger(() => 1_700_000_000_000);
    const probe = { scope: INSTANCE_POOL, provider: "p", model: "m", };
    expect(ledger.remainingTokens(probe,),).toBe(Number.POSITIVE_INFINITY,);
    expect(ledger.remainingTokens({ ...probe, tokensPerDay: 1000, },),).toBe(1000,);
    ledger.record({ ...probe, tokens: 600, },);
    expect(ledger.remainingTokens({ ...probe, tokensPerDay: 1000, },),).toBe(400,);
    ledger.record({ ...probe, tokens: 500, },);
    expect(ledger.remainingTokens({ ...probe, tokensPerDay: 1000, },),).toBe(0,);
    expect(ledger.isExhausted({ ...probe, tokensPerDay: 1000, },),).toBe(true,);
  });

  test("BYO turn debits user pool not instance pool", async () => {
    registerProvider(BYO_PROVIDER, new MockLLMProvider(),);
    const req: GenerateRequest = {
      model: "byo-model",
      messages: [{ role: "user", content: "ping", },],
      apiKey: "user-key",
      ledgerUserId: BYO_USER,
      params: {},
    };

    const response = await callWithFailover(
      [{ name: BYO_PROVIDER, provider: new MockLLMProvider(), },],
      req,
    );

    const tokens = response.usage.promptTokens + response.usage.completionTokens;
    expect(tokens,).toBeGreaterThan(0,);

    const userRows = sharedTokenLedger.snapshot({ kind: "user", userId: BYO_USER, },);
    expect(userRows,).toHaveLength(1,);
    expect(userRows[0]?.provider,).toBe(BYO_PROVIDER,);
    expect(userRows[0]?.tokensInDay,).toBe(tokens,);

    const instanceRows = sharedTokenLedger.snapshot(INSTANCE_POOL,)
      .filter((r,) => r.provider === BYO_PROVIDER && r.model === "byo-model");

    expect(instanceRows,).toEqual([],);
  });

  test("BYO subscription turn debits user pool not instance pool", async () => {
    registerProvider(SUB_PROVIDER, new MockLLMProvider(),);
    try {
      // Per-user subscription credential presented as the attempt key (the
      // userApiKeyResolver channel) + ledgerUserId: poolScopeFor routes it
      // to the user pool only, like any BYO credential.
      const req: GenerateRequest = {
        model: "sub-model",
        messages: [{ role: "user", content: "ping", },],
        apiKey: "user-subscription-credential",
        ledgerUserId: SUB_USER,
        params: {},
      };

      const response = await callWithFailover(
        [{ name: SUB_PROVIDER, provider: new MockLLMProvider(), },],
        req,
      );

      const tokens = response.usage.promptTokens + response.usage.completionTokens;
      expect(tokens,).toBeGreaterThan(0,);
      const userRows = sharedTokenLedger.snapshot({ kind: "user", userId: SUB_USER, },);
      expect(userRows,).toHaveLength(1,);
      expect(userRows[0]?.provider,).toBe(SUB_PROVIDER,);
      expect(userRows[0]?.tokensInDay,).toBe(tokens,);
      const instanceRows = sharedTokenLedger.snapshot(INSTANCE_POOL,)
        .filter((r,) => r.provider === SUB_PROVIDER && r.model === "sub-model");

      expect(instanceRows,).toEqual([],);
    } finally {
      unregisterProvider(SUB_PROVIDER,);
    }
  });

  test("instance pool exhaustion excludes candidate from auto chat routing", () => {
    unregisterProvider(EX_A,);
    unregisterProvider(EX_B,);
    registerProvider(EX_A, new MockLLMProvider(),);
    registerProvider(EX_B, new MockLLMProvider(),);
    exhaustInstanceAB();

    const names = buildFailoverList(EX_A, makeConfig(), AUTO_GEN,)
      .map((entry,) => entry.name);

    expect(names,).not.toContain(EX_A,);
    expect(names,).toContain(EX_B,);
  });

  test("pinned BYO turn unaffected by instance pool exhaustion", async () => {
    unregisterProvider(EX_A,);
    unregisterProvider(EX_B,);
    registerProvider(EX_A, new MockLLMProvider(),);
    registerProvider(EX_B, new MockLLMProvider(),);
    exhaustInstanceAB();

    // Strict pin keeps its single candidate despite instance exhaustion.
    const pinned = buildFailoverList(EX_A, makeConfig(), AUTO_GEN, { pinned: true, },)
      .map((entry,) => entry.name);

    expect(pinned,).toEqual([EX_A,],);

    // A BYO turn against the exhausted instance entry still dispatches
    // (it debits the user pool, which the instance exhaustion never blocks).
    const req: GenerateRequest = {
      model: "model-a",
      messages: [{ role: "user", content: "ping", },],
      apiKey: "user-key",
      ledgerUserId: BYO_USER,
      params: {},
    };

    const response = await callWithFailover(
      [{ name: EX_A, provider: new MockLLMProvider(), },],
      req,
    );

    expect(response.content,).toBeTypeOf("string",);
  });
});
