// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-model failover candidates (candidate-set extension): instances
 * contribute one entry per non-default `models` key; callWithFailover
 * dispatches + debits the entry model; router identity is composite
 * provider|model; pinned stays single; ToS/ledger filters key
 * correctly with expanded entries present.
 *
 * Unique provider names per case: the registry / breaker / ledger
 * singletons are process-wide.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import type { Config, PricingPer1M, } from "../../config/schema";
import { initHarnessAdminSettings, } from "../../integrations/harness/admin-settings";
import { AUTO_GEN, } from "../routing/task-signal";
import { INSTANCE_POOL, sharedTokenLedger, } from "../routing/token-ledger";
import { callWithFailover, } from "./call-with-failover";
import { circuitBreaker, } from "./circuit-breaker";
import { buildFailoverList, registerProvider, unregisterProvider, } from "./registry";
import type { GenerateResponse, LLMProvider, } from "./types";

const LIMITS = { contextLimit: 128_000, maxOutput: 4096, };

function fakeProvider(onComplete?: (model: string,) => void,): LLMProvider {
  return {
    capabilities: {} as unknown as LLMProvider["capabilities"],
    complete: async (req,) => {
      onComplete?.(req.model,);
      return {
        content: "ok",
        finishReason: "stop",
        usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5, },
      } as GenerateResponse;
    },
    stream: async () => {
      throw new Error("unused",);
    },
    healthCheck: async () => ({ status: "ok", }),
    listModels: async () => [],
  };
}

function configWithInstances(
  instances: Array<{
    name: string;
    model?: string;
    models?: Record<string, { contextLimit: number; maxOutput: number; pricingPer1M?: PricingPer1M }>;
  }>,
  defaultModels: Record<string, string>,
): Config {
  return {
    generation: {
      providers: {
        openaiCompatible: instances.map((i,) => ({
          name: i.name,
          model: i.model ?? defaultModels[i.name] ?? "m-default",
          baseUrl: "https://api.example.com/v1",
          apiKey: "test-key",
          models: i.models ?? {},
        })),
      },
      defaultModels,
    },
  } as unknown as Config;
}

describe("buildFailoverList — per-model candidates", () => {
  const registered: string[] = [];

  function reg(name: string, provider: LLMProvider = fakeProvider(),): void {
    registerProvider(name, provider,);
    registered.push(name,);
  }

  afterEach(() => {
    for (const name of registered.splice(0,)) { unregisterProvider(name,); }
  },);

  test("per-model entries generated from instance.models, instance default skipped", () => {
    reg("pm-gen",);
    const cfg = configWithInstances(
      [{ name: "pm-gen", model: "m-default", models: { "m-default": LIMITS, "m-alt": LIMITS, "m-other": LIMITS, }, },],
      { "pm-gen": "m-default", },
    );

    const list = buildFailoverList("pm-gen", cfg, undefined,);

    expect(list.map((e,) => e.model),).toEqual([undefined, "m-alt", "m-other",],);
    expect(list.every((e,) => e.name === "pm-gen"),).toBe(true,);
  });

  test("composite router identity does not collapse same-instance entries", () => {
    reg("pm-comp",);
    const cfg = configWithInstances(
      [{ name: "pm-comp", model: "m-default", models: { "m-default": LIMITS, "m-alt": LIMITS, "m-other": LIMITS, }, },],
      { "pm-comp": "m-default", },
    );

    // Signal present => router consulted (urgency default); the routed
    // order must map back to ALL THREE distinct entries, not collapse
    // the two model entries onto one provider entry.
    const list = buildFailoverList("pm-comp", cfg, AUTO_GEN,);

    expect(list,).toHaveLength(3,);
    expect(new Set(list.map((e,) => e.model),),).toEqual(new Set([undefined, "m-alt", "m-other",],),);
  });

  test("per-model pricingPer1M derives candidate cost; unpriced entries stay unknown-last", () => {
    reg("pm-price",);
    reg("pm-plain",);
    const cfg = configWithInstances(
      [
        {
          name: "pm-price",
          model: "m-default",
          models: {
            "m-default": LIMITS,
            "m-cheap": { ...LIMITS, pricingPer1M: { input: 1, output: 2, }, },
          },
        },
        { name: "pm-plain", model: "m-default", models: { "m-default": LIMITS, }, },
      ],
      { "pm-price": "m-default", "pm-plain": "m-default", },
    );

    const list = buildFailoverList("pm-price", cfg, AUTO_GEN,);

    // AUTO_GEN urgency = cheapest: the derived-price per-model entry
    // (0.7*1 + 0.3*2 = 1.3 per 1M) beats both instance-default entries,
    // whose cost stays unknown and sorts last — never excluded.
    expect(list[0]?.model,).toBe("m-cheap",);
    expect(list,).toHaveLength(3,);
    expect(list.map((e,) => e.model),).toContain(undefined,);
  });

  test("pinned list stays single-candidate regardless of models map", () => {
    reg("pm-pin",);
    const cfg = configWithInstances(
      [{ name: "pm-pin", model: "m-default", models: { "m-default": LIMITS, "m-alt": LIMITS, }, },],
      { "pm-pin": "m-default", },
    );

    const list = buildFailoverList("pm-pin", cfg, AUTO_GEN, { pinned: true, },);

    expect(list,).toHaveLength(1,);
    expect(list[0]?.model,).toBeUndefined();
  });

  test("ledger exhaustion filter keys by entry model", () => {
    reg("pm-led",);
    const cfg = configWithInstances(
      [{ name: "pm-led", model: "m-default", models: { "m-default": LIMITS, "m-alt": LIMITS, "m-other": LIMITS, }, },],
      { "pm-led": "m-default", },
    );

    sharedTokenLedger.applyUsageReports({
      scope: INSTANCE_POOL,
      provider: "pm-led",
      model: "m-alt",
      reports: [{ status: "exhausted", resetsAt: new Date(Date.now() + 3_600_000,).toISOString(), },],
    },);

    const list = buildFailoverList("pm-led", cfg, AUTO_GEN,);

    expect(list.map((e,) => e.model),).not.toContain("m-alt",);
    expect(list.map((e,) => e.model),).toContain("m-other",);
    expect(list,).toHaveLength(2,);
  });

  test("ToS pool filter truncates restricted primary before ranking, admitted per-model entries survive", () => {
    // Fresh ack state: `codex` flavor with no instance config proves
    // coding-plan-restricted; without the admin ack it is dropped by
    // the pool filter before ranking ever sees it.
    initHarnessAdminSettings({
      enabled: true,
      profiles: [{
        name: "codex",
        command: ["codex", "--acp",],
        harness: "codex",
        transport: "acp",
        tiers: { good: { model: "test/model", capabilities: ["tools",], }, },
        sandboxRoot: process.cwd(),
      } as never,],
    },);

    reg("codex",);
    reg("pm-tos",);
    const cfg = configWithInstances(
      [{ name: "pm-tos", model: "m-default", models: { "m-default": LIMITS, "m-alt": LIMITS, }, },],
      { "pm-tos": "m-default", },
    );

    const list = buildFailoverList("codex", cfg, AUTO_GEN,);

    expect(list.map((e,) => e.name),).toEqual(["pm-tos", "pm-tos",],);
    expect(list.map((e,) => e.model),).toEqual([undefined, "m-alt",],);
  });
});

describe("callWithFailover — per-entry model dispatch", () => {
  test("entry model reaches dispatch and ledger debit; default entry keeps request model", async () => {
    const seen: string[] = [];
    const provider = fakeProvider((model,) => seen.push(model,));

    await callWithFailover(
      [{ name: "pm-disp", provider, model: "m-alt", },],
      { model: "m-default", messages: [], params: {}, },
    );

    expect(seen,).toEqual(["m-alt",],);

    const rows = sharedTokenLedger.snapshot(INSTANCE_POOL,).filter((r,) => r.provider === "pm-disp");
    expect(rows.map((r,) => r.model),).toEqual(["m-alt",],);
    expect(rows[0]?.tokensInDay,).toBe(5,);

    await callWithFailover(
      [{ name: "pm-disp", provider, },],
      { model: "m-default", messages: [], params: {}, },
    );

    expect(seen,).toEqual(["m-alt", "m-default",],);
  });

  test("circuit breaker lane is composite provider|model: open alt lane does not block default entry", async () => {
    circuitBreaker.register("pm-brk|m-alt",);
    circuitBreaker.onFailure("pm-brk|m-alt",);
    circuitBreaker.onFailure("pm-brk|m-alt",);
    circuitBreaker.onFailure("pm-brk|m-alt",);
    expect(circuitBreaker.allowRequest("pm-brk|m-alt",),).toBe(false,);

    const seen: string[] = [];
    const provider = fakeProvider((model,) => seen.push(model,));
    const response = await callWithFailover(
      [
        { name: "pm-brk", provider, model: "m-alt", },
        { name: "pm-brk", provider, },
      ],
      { model: "m-default", messages: [], params: {}, },
    );

    expect(response.content,).toBe("ok",);
    expect(seen,).toEqual(["m-default",],);
  });
});
