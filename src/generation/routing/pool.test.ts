// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Slice 6 pool builder: ToS filter before ranking, auth-mode proof points
 * for generation instances, and per-chat pin parsing (Slice 5 input).
 */
import { describe, expect, test, } from "bun:test";
import type { Config, } from "../../config/schema";
import type { ProviderInstanceConfig, } from "../../config/schema/providers";
import {
  assertPinnedAdmissible,
  buildCandidatePool,
  instanceRestriction,
  parseChatPin,
  type SurfaceClass,
  surfaceClass,
} from "./pool";
import {
  AUTO_GEN,
  estimateTokensForPrompt,
  INTERACTIVE_TURN,
  type TaskSignal,
  type TaskType,
  type TosUseClass,
} from "./task-signal";
import { INSTANCE_POOL, TokenLedger, } from "./token-ledger";
import { type ProviderUsageSnapshot, sharedUsageDiscovery, } from "./usage-discovery";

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

describe("instanceRestriction auth-mode proof", () => {
  test("api-key endpoint is unrestricted, local endpoint is local, unconfigured codex fails closed restricted", () => {
    const cfg = cfgWith([
      instance({ name: "api-p", apiKey: "secret", },),
      instance({ name: "local-p", baseUrl: "http://127.0.0.1:11434/v1", },),
      instance({ name: "bare-p", baseUrl: "http://localhost:8080/v1", },),
    ],);

    expect(instanceRestriction("api-p", cfg,),).toBe("unrestricted-api",);
    expect(instanceRestriction("local-p", cfg,),).toBe("local",);
    expect(instanceRestriction("bare-p", cfg,),).toBe("local",);
    expect(instanceRestriction("codex", cfg,),).toBe("coding-plan-restricted",);
    expect(instanceRestriction("cursor", cfg,),).toBe("coding-plan-restricted",);
    expect(instanceRestriction("omp", cfg,),).toBe("unrestricted-api",);
  });

  test("subscription-auth instance (authMode or credential env ref) is coding-plan-restricted; api-key authMode proves unrestricted", () => {
    const cfg = cfgWith([
      instance({
        name: "sub-p",
        baseUrl: "https://example.invalid/v1",
        authMode: "subscription",
        subscriptionCredentialEnv: "SUB_TOKEN",
      },),
      instance({ name: "sub-env-p", baseUrl: "https://example.invalid/v1", subscriptionCredentialEnv: "SUB_TOKEN", },),
      instance({ name: "api-auth-p", baseUrl: "https://example.invalid/v1", authMode: "api-key", },),
    ],);

    expect(instanceRestriction("sub-p", cfg,),).toBe("coding-plan-restricted",);
    expect(instanceRestriction("sub-env-p", cfg,),).toBe("coding-plan-restricted",);
    expect(instanceRestriction("api-auth-p", cfg,),).toBe("unrestricted-api",);
    // (Credential value itself is covered by construction tests: only the env NAME lives here.)
  });
});

describe("instanceRestriction harness profile authMode", () => {
  test("codex profile with api-key authMode is unrestricted; without authMode stays restricted", () => {
    const cfg = {
      ...cfgWith([],),
      harness: {
        acp: {
          enabled: true,
          profiles: [
            { name: "codex-api", harness: "codex", authMode: "api-key", },
            { name: "codex-sub", harness: "codex", },
          ],
        },
      },
    } as unknown as Config;

    expect(instanceRestriction("codex-api", cfg,),).toBe("unrestricted-api",);
    expect(instanceRestriction("codex-sub", cfg,),).toBe("coding-plan-restricted",);
    expect(() => assertPinnedAdmissible("codex-api", cfg, {},)).not.toThrow();
    expect(() => assertPinnedAdmissible("codex-sub", cfg, {},)).toThrow(/codex-sub/,);
  });
});

describe("buildCandidatePool", () => {
  test("fallback never crosses into restricted provider for a chat surface; truncated pool errors naming excluded profiles; mixed pool ranking excludes restricted by default", () => {
    const cfg = cfgWith([instance({ name: "api-p", apiKey: "k", },),],);
    const mixed = buildCandidatePool(INTERACTIVE_TURN, [{ name: "codex", }, { name: "api-p", },], cfg, {},);
    expect(mixed.admitted.map((c,) => c.name),).toEqual(["api-p",],);
    expect(mixed.excluded,).toEqual(["tos_nonprogramming_unacknowledged:codex:chat",],);

    expect(() => buildCandidatePool(INTERACTIVE_TURN, [{ name: "codex", }, { name: "cursor", },], cfg, {},)).toThrow(
      /tos_nonprogramming_unacknowledged:codex/,
    );

    expect(() => buildCandidatePool(INTERACTIVE_TURN, [{ name: "codex", }, { name: "cursor", },], cfg, {},)).toThrow(
      /cursor/,
    );

    // The empty-pool error lists excluded members WITH the use that excluded them.
    expect(() => buildCandidatePool(INTERACTIVE_TURN, [{ name: "codex", }, { name: "cursor", },], cfg, {},)).toThrow(
      /codex:chat/,
    );

    const acked = buildCandidatePool(INTERACTIVE_TURN, [{ name: "codex", },], cfg, { codex: true, },);
    expect(acked.admitted.map((c,) => c.name),).toEqual(["codex",],);
  });

  test("programming surface is not filtered", () => {
    const cfg = cfgWith([instance({ name: "api-p", },),],);
    const pool = buildCandidatePool({ taskType: "harness", }, [{ name: "codex", },], cfg, {},);
    expect(pool.admitted.map((c,) => c.name),).toEqual(["codex",],);
    expect(pool.excluded,).toEqual([],);
    expect(AUTO_GEN.taskType,).toBe("auto-gen",);
  });

  test("explicitly denied use is excluded even when acked, and the pool skips to the next candidate", () => {
    const cfg = {
      ...cfgWith([instance({ name: "api-p", apiKey: "k", },),],),
      harness: {
        acp: {
          enabled: true,
          profiles: [{ name: "gemini-sub", harness: "gemini-cli", authMode: "subscription", },],
        },
      },
    } as unknown as Config;

    const signal: TaskSignal = { taskType: "auto-gen", uses: ["chat",], };
    const pool = buildCandidatePool(signal, [{ name: "gemini-sub", }, { name: "api-p", },], cfg, {
      "gemini-sub": true,
    },);

    expect(pool.admitted.map((c,) => c.name),).toEqual(["api-p",],);
    expect(pool.excluded,).toEqual(["tos_use_denied:gemini-sub:chat",],);
  });

  test("unknown use without a per-use ack is excluded with the named error; a chat ack does not admit roleplay", () => {
    const cfg = cfgWith([],);
    const chatAck = (): ReadonlySet<TosUseClass> => new Set(["chat",],);
    const roleplay: TaskSignal = { taskType: "auto-gen", uses: ["roleplay",], };
    expect(() => buildCandidatePool(roleplay, [{ name: "codex", },], cfg, {}, { ackedUsesFor: chatAck, },))
      .toThrow(/tos_nonprogramming_unacknowledged:codex:roleplay/,);

    const chat: TaskSignal = { taskType: "auto-gen", uses: ["chat",], };
    const admitted = buildCandidatePool(chat, [{ name: "codex", },], cfg, {}, { ackedUsesFor: chatAck, },);
    expect(admitted.admitted.map((c,) => c.name),).toEqual(["codex",],);
  });
});

describe("assertPinnedAdmissible", () => {
  test("chat strict-pick of restricted provider warns and blocks without admin ack; click-through proceeds with ack and does not re-grant", () => {
    const cfg = cfgWith([],);
    expect(() => assertPinnedAdmissible("codex", cfg, {},)).toThrow(
      /tos_nonprogramming_unacknowledged:codex/,
    );

    const acks: Record<string, boolean> = { codex: true, };
    expect(() => assertPinnedAdmissible("codex", cfg, acks,)).not.toThrow();
    // Proceeding under an existing ack never writes a new grant.
    expect(acks,).toEqual({ codex: true, },);
    expect(() => assertPinnedAdmissible("api-p", cfgWith([instance({ name: "api-p", apiKey: "k", },),],), {},))
      .not.toThrow();
  });

  test("a restricted use hard-errors even under a legacy ack", () => {
    const cfg = {
      ...cfgWith([],),
      harness: {
        acp: {
          enabled: true,
          profiles: [{ name: "gemini-sub", harness: "gemini-cli", authMode: "subscription", },],
        },
      },
    } as unknown as Config;

    expect(() => assertPinnedAdmissible("gemini-sub", cfg, {}, ["chat",],)).toThrow(
      /tos_use_denied:gemini-sub:chat/,
    );

    expect(() => assertPinnedAdmissible("gemini-sub", cfg, { "gemini-sub": true, }, ["chat",],)).toThrow(
      /tos_use_denied/,
    );
  });
});

describe("parseChatPin", () => {
  test("reads provider/model (and modelId alias) from chats.gm_config JSON", () => {
    expect(parseChatPin('{"provider":"p1","model":"m1"}',),).toEqual({ provider: "p1", model: "m1", },);
    expect(parseChatPin({ provider: "p1", modelId: "m2", },),).toEqual({ provider: "p1", model: "m2", },);
    expect(parseChatPin('{"streaming":1}',),).toEqual({},);
    expect(parseChatPin("not json",),).toEqual({},);
    expect(parseChatPin(undefined,),).toEqual({},);
    expect(parseChatPin(null,),).toEqual({},);
  });

  describe("buildCandidatePool — D4 tokensPerDay cap", () => {
    const NOW = 1_700_000_000_000;
    function capCfg() {
      return cfgWith([
        instance({ name: "cap-a", apiKey: "k", tokensPerDay: 1000, },),
        instance({ name: "cap-b", apiKey: "k", tokensPerDay: 1000, },),
        instance({ name: "api-p", apiKey: "k", },),
      ],);
    }

    function ledgerWith(rows: [string, number,][],) {
      const ledger = new TokenLedger(() => NOW);
      for (const [provider, tokens,] of rows) {
        ledger.record({ scope: INSTANCE_POOL, provider, model: "m1", tokens, },);
      }

      return ledger;
    }

    const optsFor = (ledger: TokenLedger,) => ({ ledger, scope: INSTANCE_POOL, modelFor: () => "m1", });

    test("cap-exhausted candidate drops; absent cap admits regardless of usage", () => {
      const ledger = ledgerWith([["cap-a", 1000,], ["api-p", 999_999,],],);
      const pool = buildCandidatePool(
        AUTO_GEN,
        [{ name: "cap-a", }, { name: "api-p", },],
        capCfg(),
        {},
        optsFor(ledger,),
      );

      expect(pool.admitted.map((c,) => c.name),).toEqual(["api-p",],);
    });

    test("cap exhaustion may empty the pool without throwing (downstream failure path)", () => {
      const ledger = ledgerWith([["cap-a", 1500,],],);
      const pool = buildCandidatePool(AUTO_GEN, [{ name: "cap-a", },], capCfg(), {}, optsFor(ledger,),);
      expect(pool.admitted,).toEqual([],);
    });

    test("background surface is not cap-filtered", () => {
      const ledger = ledgerWith([["cap-a", 1500,],],);
      const pool = buildCandidatePool(
        { taskType: "background", },
        [{ name: "cap-a", },],
        capCfg(),
        {},
        optsFor(ledger,),
      );

      expect(pool.admitted.map((c,) => c.name),).toEqual(["cap-a",],);
    });
  });

  describe("buildCandidatePool — D5 prognosis", () => {
    const NOW = 1_700_000_000_000;
    function progCfg() {
      return cfgWith([
        instance({ name: "cap-a", apiKey: "k", tokensPerDay: 1000, },),
        instance({ name: "cap-b", apiKey: "k", tokensPerDay: 1000, },),
        instance({ name: "api-p", apiKey: "k", },),
      ],);
    }

    function progLedger() {
      const ledger = new TokenLedger(() => NOW);
      ledger.record({ scope: INSTANCE_POOL, provider: "cap-a", model: "m1", tokens: 600, },);
      ledger.record({ scope: INSTANCE_POOL, provider: "cap-b", model: "m1", tokens: 100, },);
      return ledger;
    }

    const signal = { taskType: "interactive-turn" as const, estimatedTokens: 500, };

    test("interactive: candidate with headroom below estimate drops before ranking; uncapped stays", () => {
      const pool = buildCandidatePool(
        signal,
        [{ name: "cap-a", }, { name: "cap-b", }, { name: "api-p", },],
        progCfg(),
        {},
        { ledger: progLedger(), scope: INSTANCE_POOL, modelFor: () => "m1", },
      );

      expect(pool.admitted.map((c,) => c.name),).toEqual(["cap-b", "api-p",],);
    });

    test("prognosis that would empty the pool falls back to the unfiltered pool", () => {
      const pool = buildCandidatePool(signal, [{ name: "cap-a", },], progCfg(), {}, {
        ledger: progLedger(),
        scope: INSTANCE_POOL,
        modelFor: () => "m1",
      },);

      expect(pool.admitted.map((c,) => c.name),).toEqual(["cap-a",],);
    });

    test("non-interactive surface ignores the estimate", () => {
      const pool = buildCandidatePool(
        { taskType: "auto-gen", estimatedTokens: 500, },
        [{ name: "cap-a", },],
        progCfg(),
        {},
        { ledger: progLedger(), scope: INSTANCE_POOL, modelFor: () => "m1", },
      );

      expect(pool.admitted.map((c,) => c.name),).toEqual(["cap-a",],);
    });

    test("pinned candidate is exempt from cap and prognosis filters", () => {
      const ledger = progLedger();
      ledger.record({ scope: INSTANCE_POOL, provider: "cap-a", model: "m1", tokens: 500, },);
      const pool = buildCandidatePool(signal, [{ name: "cap-a", },], progCfg(), {}, {
        ledger,
        scope: INSTANCE_POOL,
        modelFor: () => "m1",
        pinnedName: "cap-a",
      },);

      expect(pool.admitted.map((c,) => c.name),).toEqual(["cap-a",],);
    });

    test("estimateTokensForPrompt estimates tokens script-aware", () => {
      expect(estimateTokensForPrompt([{ content: "12345678", },],),).toBe(2,);
      expect(estimateTokensForPrompt([{ content: "12345", },],),).toBe(2,);
      expect(estimateTokensForPrompt([],),).toBe(0,);
    });

    describe("buildCandidatePool — discovered usage snapshot", () => {
      function snapCfg() {
        return cfgWith([
          instance({ name: "cap-a", apiKey: "k", tokensPerDay: 1000, },),
          instance({ name: "cap-b", apiKey: "k", tokensPerDay: 1000, },),
        ],);
      }

      function snapFor(remaining: Record<string, number>,) {
        return (name: string,): ProviderUsageSnapshot | null => ({
          provider: name,
          source: "rate-limit-headers",
          fetchedAt: 0,
          tokensRemaining: remaining[name],
        });
      }

      const sig = { taskType: "interactive-turn" as const, estimatedTokens: 500, };

      test("known-exhausted snapshot drops before ranking; absent snapshot unchanged", () => {
        const opts = {
          ledger: new TokenLedger(() => 0),
          scope: INSTANCE_POOL,
          modelFor: () => "m1",
        };

        const dropped = buildCandidatePool(sig, [{ name: "cap-a", }, { name: "cap-b", },], snapCfg(), {}, {
          ...opts,
          usageSnapshotFor: snapFor({ "cap-a": 10, },),
        },);

        expect(dropped.admitted.map((c,) => c.name),).toEqual(["cap-b",],);

        const untouched = buildCandidatePool(sig, [{ name: "cap-a", }, { name: "cap-b", },], snapCfg(), {}, {
          ...opts,
          usageSnapshotFor: () => null,
        },);

        expect(untouched.admitted.map((c,) => c.name),).toEqual(["cap-a", "cap-b",],);
      });

      test("snapshot drop that would empty the pool falls back to the unfiltered pool", () => {
        const pool = buildCandidatePool(sig, [{ name: "cap-a", },], snapCfg(), {}, {
          ledger: new TokenLedger(() => 0),
          scope: INSTANCE_POOL,
          modelFor: () => "m1",
          usageSnapshotFor: snapFor({ "cap-a": 0, },),
        },);

        expect(pool.admitted.map((c,) => c.name),).toEqual(["cap-a",],);
      });

      test("pinned candidate is exempt from the snapshot prognosis", () => {
        const pool = buildCandidatePool(sig, [{ name: "cap-a", }, { name: "cap-b", },], snapCfg(), {}, {
          ledger: new TokenLedger(() => 0),
          scope: INSTANCE_POOL,
          modelFor: () => "m1",
          pinnedName: "cap-a",
          usageSnapshotFor: snapFor({ "cap-a": 0, },),
        },);

        expect(pool.admitted.map((c,) => c.name),).toEqual(["cap-a", "cap-b",],);
      });

      test("snapshot without tokensRemaining never drops", () => {
        const pool = buildCandidatePool(sig, [{ name: "cap-a", },], snapCfg(), {}, {
          ledger: new TokenLedger(() => 0),
          scope: INSTANCE_POOL,
          modelFor: () => "m1",
          usageSnapshotFor: (name,) => ({ provider: name, source: "openrouter-key", fetchedAt: 0, spendUsd: 999, }),
        },);

        expect(pool.admitted.map((c,) => c.name),).toEqual(["cap-a",],);
      });

      test("default path kicks one background refresh on peek miss and never awaits it", async () => {
        const calls: string[] = [];
        let release: (res: Response,) => void = () => undefined;
        const gate = new Promise<Response>((resolve,) => {
          release = resolve;
        },);

        const originalFetch = globalThis.fetch;
        globalThis.fetch = (async (url: string | URL | Request,) => {
          calls.push(String(url,),);
          return await gate;
        }) as typeof fetch;

        try {
          const cfg = cfgWith([
            instance({ name: "or-p", baseUrl: "https://openrouter.ai/api/v1", apiKey: "k", tokensPerDay: 1000, },),
          ],);

          const build = () =>
            buildCandidatePool(sig, [{ name: "or-p", },], cfg, {}, {
              ledger: new TokenLedger(() => 0),
              scope: INSTANCE_POOL,
              modelFor: () => "m1",
            },);

          expect(build().admitted.map((c,) => c.name),).toEqual(["or-p",],);
          expect(build().admitted.map((c,) => c.name),).toEqual(["or-p",],);
          await new Promise((resolve,) => setTimeout(resolve, 0,));
          expect(calls,).toHaveLength(1,);
          release(
            new Response(JSON.stringify({ data: { usage: 1, limit_remaining: 5, }, },), {
              status: 200,
              headers: { "content-type": "application/json", },
            },),
          );

          await new Promise((resolve,) => setTimeout(resolve, 0,));
          expect(sharedUsageDiscovery.peek("or-p",)?.spendUsd,).toBe(1,);
        } finally {
          globalThis.fetch = originalFetch;
        }
      });
    });
  });
});

describe("surfaceClass", () => {
  test("is unchanged for every existing task type", () => {
    const aux: readonly TaskType[] = [
      "transition",
      "intent",
      "memory",
      "nsfw",
      "moderation",
      "gm-tool",
      "prompt-improve",
      "prompt-analysis",
      "injection-check",
      "message-action",
      "chat-title",
      "rag-ask",
      "carriage",
      "adapt",
      "immersion-audit",
      "image-prompt",
      "minimax-prompt",
      "battle-summary",
      "context-compaction",
      "growth-assist",
    ];

    const expected: readonly (readonly [TaskType, SurfaceClass,])[] = [
      ["interactive-turn", "non-programming",],
      ["auto-gen", "non-programming",],
      ["harness", "programming",],
      ["background", "programming",],
      ["reranking", "programming",],
      ...aux.map((task,) => [task, "non-programming",] as const),
    ];

    for (const [task, surface,] of expected) {
      expect(surfaceClass(task,),).toBe(surface,);
    }
  });
});
