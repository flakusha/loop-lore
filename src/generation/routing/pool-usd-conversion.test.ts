// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * D5 prognosis USD conversion: a USD-only usage snapshot
 * (`remainingUsd` without `tokensRemaining`) drops a priced candidate
 * when the affordable token estimate is below the turn estimate.
 * Unpriced/zero-priced candidates are unchanged.
 */
import { describe, expect, test, } from "bun:test";
import type { Config, } from "../../config/schema";
import type { ProviderInstanceConfig, } from "../../config/schema/providers";
import { buildCandidatePool, } from "./pool";
import type { PricingPer1M, } from "./provider-pricing";
import { INSTANCE_POOL, TokenLedger, } from "./token-ledger";
import type { ProviderUsageSnapshot, } from "./usage-discovery";

function instance(partial: Partial<ProviderInstanceConfig>,): ProviderInstanceConfig {
  return {
    name: "api-p",
    label: "API",
    baseUrl: "https://api.example.com/v1",
    model: "m1",
    timeout: 1000,
    retries: 0,
    allowUserApiKey: true,
    models: {},
    ...partial,
  };
}

function cfgWith(instances: ProviderInstanceConfig[],): Config {
  return {
    generation: {
      providers: { openaiCompatible: instances, },
      defaultProvider: instances[0]?.name ?? "",
      defaultModels: {},
    },
  } as unknown as Config;
}

interface Priced {
  name: string;
  pricingPer1M?: PricingPer1M;
  costPer1kTokens?: number;
}

const sig = { taskType: "interactive-turn" as const, estimatedTokens: 500, };

function usdFor(remainingUsd: Record<string, number>,): (name: string,) => ProviderUsageSnapshot | null {
  return (name,) => ({ provider: name, source: "openrouter-key", fetchedAt: 0, remainingUsd: remainingUsd[name], });
}

function baseOpts() {
  return { ledger: new TokenLedger(() => 0), scope: INSTANCE_POOL, modelFor: () => "m1", };
}

describe("buildCandidatePool — USD snapshot conversion", () => {
  const cfg = cfgWith([
    instance({ name: "cap-a", apiKey: "k", },),
    instance({ name: "cap-b", apiKey: "k", },),
  ],);

  test("priced candidate drops when USD budget affords fewer tokens than the estimate; unpriced twin kept", () => {
    // $10/1M both ways → $0.001 affords 100 tokens < 500 estimate.
    const pool = buildCandidatePool(
      sig,
      [
        { name: "cap-a", pricingPer1M: { input: 10, output: 10, }, },
        { name: "cap-b", },
      ],
      cfg,
      {},
      {
        ...baseOpts(),
        usageSnapshotFor: usdFor({ "cap-a": 0.001, "cap-b": 0.001, },),
      },
    );

    expect(pool.admitted.map((c,) => c.name),).toEqual(["cap-b",],);
  });

  test("conservative price is max(input, derived blend): pricey output shrinks the budget below the estimate", () => {
    // Input-only would afford 0.02 * 1e6 / 1 = 20000 tokens (keep);
    // derived blend 0.7*1 + 0.3*100 = 30.7/1M affords ~651 — still
    // above a 500 estimate, so use a larger estimate to discriminate.
    const pool = buildCandidatePool(
      { taskType: "interactive-turn", estimatedTokens: 1000, },
      [
        { name: "cap-a", pricingPer1M: { input: 1, output: 100, }, },
        { name: "cap-b", },
      ],
      cfg,
      {},
      {
        ...baseOpts(),
        usageSnapshotFor: usdFor({ "cap-a": 0.02, "cap-b": 0.02, },),
      },
    );

    expect(pool.admitted.map((c,) => c.name),).toEqual(["cap-b",],);
  });

  test("legacy scalar costPer1kTokens converts when no components are present", () => {
    // 0.01/1k = $10/1M → $0.001 affords 100 tokens < 500.
    const pool = buildCandidatePool(
      sig,
      [
        { name: "cap-a", costPer1kTokens: 0.01, },
        { name: "cap-b", },
      ],
      cfg,
      {},
      {
        ...baseOpts(),
        usageSnapshotFor: usdFor({ "cap-a": 0.001, "cap-b": 0.001, },),
      },
    );

    expect(pool.admitted.map((c,) => c.name),).toEqual(["cap-b",],);
  });

  test("zero price never converts (no division by zero, no drop)", () => {
    const pool = buildCandidatePool(
      sig,
      [
        { name: "cap-a", pricingPer1M: { input: 0, output: 0, }, },
      ],
      cfg,
      {},
      {
        ...baseOpts(),
        usageSnapshotFor: usdFor({ "cap-a": 0.001, },),
      },
    );

    expect(pool.admitted.map((c,) => c.name),).toEqual(["cap-a",],);
  });

  test("cache-only pricing never converts", () => {
    const pool = buildCandidatePool(
      sig,
      [
        { name: "cap-a", pricingPer1M: { cacheWrite: 10, cacheRead: 1, }, },
      ],
      cfg,
      {},
      {
        ...baseOpts(),
        usageSnapshotFor: usdFor({ "cap-a": 0.001, },),
      },
    );

    expect(pool.admitted.map((c,) => c.name),).toEqual(["cap-a",],);
  });

  test("explicit tokensRemaining wins over the USD conversion", () => {
    const pool = buildCandidatePool(
      sig,
      [
        { name: "cap-a", pricingPer1M: { input: 10, output: 10, }, },
        { name: "cap-b", },
      ],
      cfg,
      {},
      {
        ...baseOpts(),
        usageSnapshotFor: (name,) => ({
          provider: name,
          source: "openrouter-key",
          fetchedAt: 0,
          tokensRemaining: 100_000,
          remainingUsd: 0.001,
        }),
      },
    );

    expect(pool.admitted.map((c,) => c.name),).toEqual(["cap-a", "cap-b",],);
  });

  test("pinned candidate is exempt from the USD prognosis; empty-pool fallback preserved", () => {
    const pinned = buildCandidatePool(
      sig,
      [
        { name: "cap-a", pricingPer1M: { input: 10, output: 10, }, },
      ] satisfies Priced[],
      cfg,
      {},
      {
        ...baseOpts(),
        pinnedName: "cap-a",
        usageSnapshotFor: usdFor({ "cap-a": 0.001, },),
      },
    );

    expect(pinned.admitted.map((c,) => c.name),).toEqual(["cap-a",],);

    const fallback = buildCandidatePool(
      sig,
      [
        { name: "cap-a", pricingPer1M: { input: 10, output: 10, }, },
      ] satisfies Priced[],
      cfg,
      {},
      {
        ...baseOpts(),
        usageSnapshotFor: usdFor({ "cap-a": 0.001, },),
      },
    );

    expect(fallback.admitted.map((c,) => c.name),).toEqual(["cap-a",],);
  });
});
