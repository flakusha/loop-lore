// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * $/1M pricing derivation: component -> legacy per-1k scalar (input-
 * weighted), partial/cache-only pricing, unusable-component handling,
 * already-fetched catalog parsing, and the router cost tie-break
 * (derived-cheaper wins; unknown stays last, unchanged semantics).
 */
import { describe, expect, test, } from "bun:test";
import { modelInfoFromOpenAi, } from "../providers/openai-compatible/metadata";
import {
  deriveCostPer1kTokens,
  isPricingPer1MValid,
  pricingPer1MFromCatalogRaw,
  sanitizePricingPer1M,
} from "./provider-pricing";
import { ModelRouter, type RoutableModel, } from "./router";
import { AUTO_GEN, } from "./task-signal";

describe("deriveCostPer1kTokens", () => {
  test("absent pricing derives undefined (unknown, never fabricated)", () => {
    expect(deriveCostPer1kTokens(undefined,),).toBeUndefined();
    expect(deriveCostPer1kTokens({},),).toBeUndefined();
  });

  test("input-only and output-only components derive directly", () => {
    expect(deriveCostPer1kTokens({ input: 3, },),).toBeCloseTo(0.003,);
    expect(deriveCostPer1kTokens({ output: 15, },),).toBeCloseTo(0.015,);
  });

  test("input+output use the documented 0.7/0.3 input-weighted blend", () => {
    expect(deriveCostPer1kTokens({ input: 3, output: 15, },),).toBeCloseTo(0.0066,);
  });

  test("cache components alongside input/output do not enter the scalar", () => {
    expect(
      deriveCostPer1kTokens({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, },),
    ).toBeCloseTo(0.0066,);
  });

  test("cache-only pricing still derives a scalar (mean of present cache components)", () => {
    expect(deriveCostPer1kTokens({ cacheRead: 0.3, },),).toBeCloseTo(0.0003,);
    expect(deriveCostPer1kTokens({ cacheRead: 0.3, cacheWrite: 3.7, },),).toBeCloseTo(0.002,);
  });

  test("zero is a known price, not unknown", () => {
    expect(deriveCostPer1kTokens({ input: 0, output: 0, },),).toBe(0,);
  });

  test("unusable components are ignored as if absent", () => {
    expect(deriveCostPer1kTokens({ input: -1, output: 15, },),).toBeCloseTo(0.015,);
    expect(deriveCostPer1kTokens({ input: Number.NaN, },),).toBeUndefined();
    expect(sanitizePricingPer1M({ input: -1, output: 15, },),).toEqual({ output: 15, },);
    expect(sanitizePricingPer1M(undefined,),).toBeUndefined();
  });

  test("validation rejects negative/non-finite components, accepts absent", () => {
    expect(isPricingPer1MValid(undefined,),).toBe(true,);
    expect(isPricingPer1MValid({ input: 0, output: 15, cacheRead: 0.3, },),).toBe(true,);
    expect(isPricingPer1MValid({ input: -1, },),).toBe(false,);
    expect(isPricingPer1MValid({ output: Number.POSITIVE_INFINITY, },),).toBe(false,);
  });
});

describe("pricingPer1MFromCatalogRaw", () => {
  test("parses OpenRouter per-token pricing into $/1M, skipping the -1 sentinel", () => {
    const pricing = pricingPer1MFromCatalogRaw({
      pricing: {
        prompt: "0.000003",
        completion: "0.000015",
        input_cache_read: "0.0000003",
        input_cache_write: "-1",
      },
    },);

    expect(pricing?.input,).toBeCloseTo(3,);
    expect(pricing?.output,).toBeCloseTo(15,);
    expect(pricing?.cacheRead,).toBeCloseTo(0.3,);
    expect(pricing?.cacheWrite,).toBeUndefined();
  });

  test("no usable catalog pricing derives undefined", () => {
    expect(pricingPer1MFromCatalogRaw(undefined,),).toBeUndefined();
    expect(pricingPer1MFromCatalogRaw({},),).toBeUndefined();
    expect(pricingPer1MFromCatalogRaw({ pricing: { prompt: "-1", completion: "-1", }, },),).toBeUndefined();
  });

  test("modelInfoFromOpenAi carries derived pricePer1M from the fetched raw entry", () => {
    const info = modelInfoFromOpenAi({
      id: "some-model",
      pricing: { prompt: "0.000001", completion: "0.000002", },
    },);

    expect(info.pricePer1M?.input,).toBeCloseTo(1,);
    expect(info.pricePer1M?.output,).toBeCloseTo(2,);
  });
});

describe("router cheapest with $/1M components", () => {
  function candidate(partial: Partial<RoutableModel> & { name: string },): RoutableModel {
    return { model: `${partial.name}-model`, capabilities: {}, ...partial, };
  }

  test("derived-cheaper candidate wins; unknown stays last (unchanged semantics)", () => {
    const router = new ModelRouter();

    const routed = router.route(AUTO_GEN, [
      candidate({ name: "unknown", },),
      candidate({ name: "scalar-pricey", costPer1kTokens: 0.01, },),
      candidate({ name: "derived-cheap", pricingPer1M: { input: 1, output: 2, }, },),
    ],);

    expect(routed.primary?.name,).toBe("derived-cheap",);
    expect(routed.fallbacks.map((m,) => m.name),).toEqual(["scalar-pricey", "unknown",],);
  });

  test("an explicit legacy scalar wins over components on the same candidate", () => {
    const router = new ModelRouter();

    const routed = router.route(AUTO_GEN, [
      candidate({ name: "components-only", pricingPer1M: { input: 1, output: 2, }, },),
      candidate({ name: "scalar-wins", costPer1kTokens: 0.0001, pricingPer1M: { input: 50, output: 60, }, },),
    ],);

    expect(routed.primary?.name,).toBe("scalar-wins",);
  });
});
