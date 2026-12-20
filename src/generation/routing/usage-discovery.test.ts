// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Provider usage discovery: fetcher parsing with stubbed fetch,
 * failure-to-null, no-credential no-fetch, header harvesting, and
 * cache TTL / stale-on-error behavior.
 */
import { describe, expect, test, } from "bun:test";
import type { Config, } from "../../config/schema";
import type { ProviderInstanceConfig, } from "../../config/schema/providers";
import {
  fetchProviderUsage,
  type ProviderUsageSnapshot,
  snapshotFromRateLimitHeaders,
  UsageDiscoveryCache,
} from "./usage-discovery";

interface CapturedCall {
  url: string;
  headers: Record<string, string>;
}

function stubFetch(
  respond: (call: CapturedCall,) => Response | Promise<Response>,
  calls: CapturedCall[] = [],
): { fetchFn: (url: string, init: { headers: unknown },) => Promise<Response>; calls: CapturedCall[] } {
  return {
    calls,
    fetchFn: async (url, init,) => {
      // safeFetch may hand the stub a Headers instance; normalize to a
      // lowercase-keyed record (Headers entries are lowercase by spec).
      const headers: Record<string, string> = {};
      const raw = init.headers as Headers | Record<string, string> | undefined;
      if (raw && typeof (raw as Headers).entries === "function") {
        for (const [k, v,] of (raw as Headers).entries()) { headers[k.toLowerCase()] = v; }
      } else if (raw) {
        for (const [k, v,] of Object.entries(raw,)) { headers[k.toLowerCase()] = v; }
      }

      const call = { url, headers, };
      calls.push(call,);
      return await respond(call,);
    },
  };
}

function jsonResponse(body: unknown, status = 200,): Response {
  return new Response(JSON.stringify(body,), { status, headers: { "content-type": "application/json", }, },);
}

function orInstance(partial: Partial<ProviderInstanceConfig> = {},): ProviderInstanceConfig {
  return {
    name: "or-p",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    apiKey: "or-key",
    model: "m1",
    timeout: 1000,
    retries: 0,
    allowUserApiKey: true,
    models: {},
    ...partial,
  };
}

function cfgWithInstance(instance: ProviderInstanceConfig,): Config {
  return {
    generation: {
      providers: { openaiCompatible: [instance,], },
      defaultProvider: instance.name,
      defaultModels: {},
    },
  } as unknown as Config;
}

function deeplCfg(authKey: string,): Config {
  return {
    generation: {
      providers: {
        openaiCompatible: [],
        deepl: {
          name: "deepl-p",
          label: "DeepL",
          authKey,
          freeTier: false,
          model: "en-us",
          timeout: 1000,
          retries: 0,
          allowUserApiKey: false,
        },
      },
      defaultProvider: "",
      defaultModels: {},
    },
  } as unknown as Config;
}

describe("fetchProviderUsage openrouter", () => {
  test("parses usage/limit/limit_remaining from GET /api/v1/key with the inference key", async () => {
    const { fetchFn, calls, } = stubFetch(() =>
      jsonResponse({ data: { usage: 12.5, limit: 100, limit_remaining: 87.5, }, },)
    );

    const snap = await fetchProviderUsage("or-p", cfgWithInstance(orInstance(),), { fetchFn, },);

    expect(snap?.provider,).toBe("or-p",);
    expect(snap?.source,).toBe("openrouter-key",);
    expect(snap?.spendUsd,).toBe(12.5,);
    expect(snap?.limitUsd,).toBe(100,);
    expect(snap?.remainingUsd,).toBe(87.5,);
    expect(snap?.tokensRemaining,).toBeUndefined();
    expect(calls,).toHaveLength(1,);
    expect(calls[0]?.url,).toBe("https://openrouter.ai/api/v1/key",);
    expect(calls[0]?.headers["authorization"],).toBe("Bearer or-key",);
  });

  test("falls back to effective_budget fields when top-level fields are absent", async () => {
    const { fetchFn, } = stubFetch(() =>
      jsonResponse({
        data: {
          usage: 2,
          effective_budget: {
            limit_usd: 50,
            spend_usd: 2,
            remaining_usd: 48,
            resets_at: "2027-01-01T00:00:00Z",
          },
        },
      },)
    );

    const snap = await fetchProviderUsage("or-p", cfgWithInstance(orInstance(),), { fetchFn, },);

    expect(snap?.limitUsd,).toBe(50,);
    expect(snap?.remainingUsd,).toBe(48,);
    expect(snap?.resetAt,).toBe("2027-01-01T00:00:00Z",);
  });

  test("apiKeyEnv wins over inline apiKey; missing env var means no fetch", async () => {
    const envName = "LOOPLORE_TEST_USAGE_OR_KEY";
    process.env[envName] = "env-key";
    try {
      const { fetchFn, calls, } = stubFetch(() => jsonResponse({ data: { usage: 1, }, },));
      const cfg = cfgWithInstance(orInstance({ apiKey: "inline-ignored", apiKeyEnv: envName, },),);
      await fetchProviderUsage("or-p", cfg, { fetchFn, },);
      expect(calls[0]?.headers["authorization"],).toBe("Bearer env-key",);
    } finally {
      delete process.env[envName];
    }

    const { fetchFn, calls, } = stubFetch(() => jsonResponse({ data: { usage: 1, }, },));
    const snapMissing = await fetchProviderUsage(
      "or-p",
      cfgWithInstance(orInstance({ apiKey: undefined, apiKeyEnv: envName, },),),
      { fetchFn, },
    );

    expect(snapMissing,).toBeNull();
    expect(calls,).toHaveLength(0,);
  });

  test("no credential resolves to no fetch and null; non-openrouter host is not probed", async () => {
    const { fetchFn, calls, } = stubFetch(() => jsonResponse({ data: { usage: 1, }, },));

    expect(await fetchProviderUsage("or-p", cfgWithInstance(orInstance({ apiKey: undefined, },),), { fetchFn, },),)
      .toBeNull();

    expect(
      await fetchProviderUsage(
        "other-p",
        cfgWithInstance(orInstance({ name: "other-p", baseUrl: "https://api.example.com/v1", },),),
        { fetchFn, },
      ),
    ).toBeNull();

    expect(calls,).toHaveLength(0,);
  });

  test("fetch throw and non-2xx both resolve to null, never throw", async () => {
    const throwing = stubFetch(() => {
      throw new Error("network down",);
    },);

    expect(await fetchProviderUsage("or-p", cfgWithInstance(orInstance(),), { fetchFn: throwing.fetchFn, },),)
      .toBeNull();

    const failing = stubFetch(() => jsonResponse({ error: "nope", }, 401,));
    expect(await fetchProviderUsage("or-p", cfgWithInstance(orInstance(),), { fetchFn: failing.fetchFn, },),)
      .toBeNull();
  });
});

describe("fetchProviderUsage deepl", () => {
  test("parses character_count/limit into used and remaining", async () => {
    const { fetchFn, calls, } = stubFetch(() => jsonResponse({ character_count: 400, character_limit: 1000, },));
    const snap = await fetchProviderUsage("deepl-p", deeplCfg("dl-key",), { fetchFn, },);

    expect(snap?.source,).toBe("deepl-usage",);
    expect(snap?.tokensUsed,).toBe(400,);
    expect(snap?.tokensRemaining,).toBe(600,);
    expect(calls[0]?.url,).toBe("https://api.deepl.com/v2/usage",);
    expect(calls[0]?.headers["deepl-auth-key"],).toBe("dl-key",);
  });

  test("unlimited sentinel limit leaves remaining unknown", async () => {
    const { fetchFn, } = stubFetch(() => jsonResponse({ character_count: 5, character_limit: 1e12, },));
    const snap = await fetchProviderUsage("deepl-p", deeplCfg("dl-key",), { fetchFn, },);

    expect(snap?.tokensUsed,).toBe(5,);
    expect(snap?.tokensRemaining,).toBeUndefined();
  });

  test("empty auth key means no fetch and null", async () => {
    const { fetchFn, calls, } = stubFetch(() => jsonResponse({ character_count: 1, },));
    expect(await fetchProviderUsage("deepl-p", deeplCfg("",), { fetchFn, },),).toBeNull();
    expect(calls,).toHaveLength(0,);
  });
});

describe("snapshotFromRateLimitHeaders", () => {
  test("reads anthropic headers with an ISO reset", () => {
    const snap = snapshotFromRateLimitHeaders(
      "anth-p",
      new Headers({
        "anthropic-ratelimit-tokens-remaining": "42000",
        "anthropic-ratelimit-tokens-reset": "2026-12-20T13:00:00Z",
      },),
      1000,
    );

    expect(snap?.tokensRemaining,).toBe(42000,);
    expect(snap?.resetAt,).toBe("2026-12-20T13:00:00Z",);
    expect(snap?.fetchedAt,).toBe(1000,);
    expect(snap?.source,).toBe("rate-limit-headers",);
  });

  test("reads x-ratelimit headers with a seconds reset from a plain record", () => {
    const snap = snapshotFromRateLimitHeaders("groq-p", {
      "X-RateLimit-Remaining-Tokens": "7",
      "x-ratelimit-reset-tokens": "60",
    }, 0,);

    expect(snap?.tokensRemaining,).toBe(7,);
    expect(snap?.resetAt,).toBe(new Date(60_000,).toISOString(),);
  });

  test("no remaining header means null", () => {
    expect(snapshotFromRateLimitHeaders("p", new Headers({ "x-other": "1", },), 0,),).toBeNull();
    expect(snapshotFromRateLimitHeaders("p", {}, 0,),).toBeNull();
  });
});

describe("UsageDiscoveryCache", () => {
  test("refresh caches within TTL, refetches after, and serves stale on fetch error", async () => {
    let now = 1000;
    const cache = new UsageDiscoveryCache({ ttlMs: 1000, clock: () => now, },);
    let failing = false;
    const { fetchFn, calls, } = stubFetch(() => {
      if (failing) { throw new Error("down",); }
      return jsonResponse({ data: { usage: 3, limit_remaining: 9, }, },);
    },);

    const first = await cache.refresh("or-p", { cfg: cfgWithInstance(orInstance(),), deps: { fetchFn, }, },);
    expect(first?.spendUsd,).toBe(3,);
    const second = await cache.refresh("or-p", { cfg: cfgWithInstance(orInstance(),), deps: { fetchFn, }, },);
    expect(second,).toBe(first,);
    expect(calls,).toHaveLength(1,);

    now += 1001;
    failing = true;
    const stale = await cache.refresh("or-p", { cfg: cfgWithInstance(orInstance(),), deps: { fetchFn, }, },);
    expect(stale,).toBe(first,);

    expect(cache.peek("never-seen",),).toBeNull();
    const manual: ProviderUsageSnapshot = {
      provider: "manual-p",
      source: "rate-limit-headers",
      fetchedAt: now,
      tokensRemaining: 5,
    };

    cache.record(manual,);
    expect(cache.peek("manual-p",),).toBe(manual,);
  });

  test("refresh with no cache and failing fetch resolves null", async () => {
    const cache = new UsageDiscoveryCache({ clock: () => 0, },);
    const { fetchFn, } = stubFetch(() => {
      throw new Error("down",);
    },);

    expect(await cache.refresh("or-p", { cfg: cfgWithInstance(orInstance(),), deps: { fetchFn, }, },),).toBeNull();
  });
});

describe("UsageDiscoveryCache background population", () => {
  const flush = () => new Promise<void>((resolve,) => setTimeout(resolve, 0,));

  test("concurrent refresh joins one in-flight fetch", async () => {
    const cache = new UsageDiscoveryCache({ clock: () => 0, },);
    let calls = 0;
    let release: (res: Response,) => void = () => undefined;
    const gate = new Promise<Response>((resolve,) => {
      release = resolve;
    },);

    const fetchFn = async () => {
      calls++;
      return await gate;
    };

    const cfg = cfgWithInstance(orInstance(),);
    const first = cache.refresh("or-p", { cfg, deps: { fetchFn, }, },);
    const second = cache.refresh("or-p", { cfg, deps: { fetchFn, }, },);
    await flush();
    expect(calls,).toBe(1,);
    release(jsonResponse({ data: { usage: 3, }, },),);
    const [a, b,] = await Promise.all([first, second,],);
    expect(a,).toBe(b,);
    expect(a?.spendUsd,).toBe(3,);
  });

  test("refreshInBackground never awaits the fetch and dedups repeat kicks", async () => {
    const cache = new UsageDiscoveryCache({ clock: () => 0, },);
    let calls = 0;
    let release: (res: Response,) => void = () => undefined;
    const gate = new Promise<Response>((resolve,) => {
      release = resolve;
    },);

    const fetchFn = async () => {
      calls++;
      return await gate;
    };

    const cfg = cfgWithInstance(orInstance(),);
    cache.refreshInBackground("or-p", { cfg, deps: { fetchFn, }, },);
    cache.refreshInBackground("or-p", { cfg, deps: { fetchFn, }, },);
    await flush();
    expect(calls,).toBe(1,);
    expect(cache.peek("or-p",),).toBeNull();
    release(jsonResponse({ data: { usage: 7, }, },),);
    await flush();
    expect(cache.peek("or-p",)?.spendUsd,).toBe(7,);
    cache.refreshInBackground("or-p", { cfg, deps: { fetchFn, }, },);
    await flush();
    expect(calls,).toBe(1,);
  });

  test("failed fetches are throttled for one TTL instead of storming", async () => {
    let now = 0;
    const cache = new UsageDiscoveryCache({ ttlMs: 1000, clock: () => now, },);
    let calls = 0;
    const fetchFn = async () => {
      calls++;
      throw new Error("down",);
    };

    const cfg = cfgWithInstance(orInstance(),);
    expect(await cache.refresh("or-p", { cfg, deps: { fetchFn, }, },),).toBeNull();
    expect(await cache.refresh("or-p", { cfg, deps: { fetchFn, }, },),).toBeNull();
    expect(calls,).toBe(1,);
    now += 1001;
    expect(await cache.refresh("or-p", { cfg, deps: { fetchFn, }, },),).toBeNull();
    expect(calls,).toBe(2,);
  });
});
