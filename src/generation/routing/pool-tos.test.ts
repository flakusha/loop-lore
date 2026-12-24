// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct behavior tests for the pool-tos helpers extracted from pool.ts:
 * instance lookup/cap resolution, ToS applicability rows, surface classing
 * and named use-denial codes.
 */
import { describe, expect, test, } from "bun:test";
import type { Config, } from "../../config/schema";
import type { ProviderInstanceConfig, } from "../../config/schema/providers";
import { TOS_MATRIX_VERSION, } from "../../integrations/harness/provider-tos";
import {
  findInstanceConfig,
  instanceTokensPerDay,
  instanceTosApplicability,
  isExcludedFromNonProgramming,
  isNonProgrammingSurface,
  useDenialCode,
} from "./pool-tos";
import type { TaskType, TosUseClass, } from "./task-signal";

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

function cfgWith(
  instances: ProviderInstanceConfig[],
  extra?: {
    anthropic?: ProviderInstanceConfig;
    ollamaNative?: ProviderInstanceConfig;
    profiles?: { name: string; harness: string; authMode?: string }[];
  },
): Config {
  return {
    generation: {
      providers: {
        openaiCompatible: instances,
        anthropic: extra?.anthropic,
        ollamaNative: extra?.ollamaNative,
      },
      defaultProvider: instances[0]?.name ?? "",
      defaultModels: {},
    },
    harness: {
      acp: {
        enabled: true,
        profiles: extra?.profiles ?? [],
      },
    },
  } as unknown as Config;
}

const NO_ACKS: ReadonlySet<TosUseClass> = new Set();

describe("findInstanceConfig", () => {
  test("resolves an openaiCompatible instance by name", () => {
    const target = instance({ name: "api-p", model: "m-blue", },);
    const cfg = cfgWith([instance({ name: "other", },), target,],);

    expect(findInstanceConfig("api-p", cfg,),).toBe(target,);
    expect(findInstanceConfig("missing", cfg,),).toBeUndefined();
  });

  test("resolves anthropic and ollamaNative instances by name", () => {
    const anthropic = instance({ name: "anth", baseUrl: "https://anthropic.example/v1", },);
    const ollama = instance({ name: "ollama-local", baseUrl: "http://127.0.0.1:11434/v1", },);
    const cfg = cfgWith([], { anthropic, ollamaNative: ollama, },);

    expect(findInstanceConfig("anth", cfg,),).toBe(anthropic,);
    expect(findInstanceConfig("ollama-local", cfg,),).toBe(ollama,);
    expect(findInstanceConfig("anth", undefined,),).toBeUndefined();
  });
});

describe("instanceTokensPerDay", () => {
  test("returns the configured cap for the matching instance", () => {
    const cfg = cfgWith([
      instance({ name: "capped", tokensPerDay: 4200, },),
      instance({ name: "uncapped", },),
    ],);

    expect(instanceTokensPerDay("capped", cfg,),).toBe(4200,);
    expect(instanceTokensPerDay("uncapped", cfg,),).toBeUndefined();
    expect(instanceTokensPerDay("missing", cfg,),).toBeUndefined();
    expect(instanceTokensPerDay("capped", undefined,),).toBeUndefined();
  });
});

describe("isNonProgrammingSurface", () => {
  test("classifies chat, auto-gen and aux surfaces non-programming and harness/background/rerank programming", () => {
    const nonProgramming: readonly TaskType[] = ["interactive-turn", "auto-gen", "memory", "chat-title", "nsfw",];
    const programming: readonly TaskType[] = ["harness", "background", "reranking",];

    for (const taskType of nonProgramming) {
      expect(isNonProgrammingSurface(taskType,),).toBe(true,);
    }

    for (const taskType of programming) {
      expect(isNonProgrammingSurface(taskType,),).toBe(false,);
    }
  });
});

describe("instanceTosApplicability", () => {
  test("resolves harness profile auth modes to api/subscription/local entitlement rows", () => {
    const cfg = cfgWith([], {
      profiles: [
        { name: "codex-api", harness: "codex", authMode: "api-key", },
        { name: "codex-sub", harness: "codex", authMode: "subscription", },
        { name: "codex-local", harness: "codex", authMode: "local", },
      ],
    },);

    const api = instanceTosApplicability("codex-api", cfg,);
    expect(api.entitlement,).toBe("api",);
    expect(api.matrixVersion,).toBe(TOS_MATRIX_VERSION,);
    expect(api.uses.chat.verdict,).toBe("allowed",);

    const sub = instanceTosApplicability("codex-sub", cfg,);
    expect(sub.entitlement,).toBe("subscription",);
    expect(sub.uses.coding.verdict,).toBe("allowed",);
    expect(sub.uses.chat.verdict,).toBe("unknown",);

    const local = instanceTosApplicability("codex-local", cfg,);
    expect(local.entitlement,).toBe("local",);
    expect(local.uses.chat.verdict,).toBe("allowed",);
  });

  test("local baseUrl on a known flavor and unknown flavor fallback fail closed correctly", () => {
    const localCfg = cfgWith([
      instance({ name: "codex", baseUrl: "http://127.0.0.1:11434/v1", },),
    ],);

    const local = instanceTosApplicability("codex", localCfg,);
    expect(local.entitlement,).toBe("local",);
    expect(local.uses.roleplay.verdict,).toBe("allowed",);

    const unknown = instanceTosApplicability("no-such-provider", undefined,);
    expect(unknown.entitlement,).toBe("unknown",);
    expect(unknown.uses.coding.verdict,).toBe("allowed",);
    expect(unknown.uses.chat.verdict,).toBe("unknown",);
  });
});

describe("useDenialCode", () => {
  test("admits unrestricted, local and unknown unconfigured names", () => {
    const cfg = cfgWith([
      instance({ name: "api-p", authMode: "api-key", apiKey: "k", },),
      instance({ name: "local-p", baseUrl: "http://localhost:11434/v1", },),
    ],);

    expect(useDenialCode("api-p", cfg, ["chat",], NO_ACKS,),).toBeNull();
    expect(useDenialCode("local-p", cfg, ["chat",], NO_ACKS,),).toBeNull();
    expect(useDenialCode("no-such-provider", cfg, ["chat",], NO_ACKS,),).toBeNull();
  });

  test("requires an ack per unknown use and returns the exact denied-code shape", () => {
    const cfg = cfgWith([],);

    expect(useDenialCode("codex", cfg, ["chat",], NO_ACKS,),).toBe(
      "tos_nonprogramming_unacknowledged:codex:chat",
    );

    expect(useDenialCode("codex", cfg, ["chat",], new Set<TosUseClass>(["chat",],),),).toBeNull();

    expect(
      useDenialCode("codex", cfg, ["chat", "roleplay",], new Set<TosUseClass>(["chat",],),),
    ).toBe("tos_nonprogramming_unacknowledged:codex:roleplay",);

    // Coding is allowed even on a restricted flavor with no acknowledgement.
    expect(useDenialCode("codex", cfg, ["coding",], NO_ACKS,),).toBeNull();
  });

  test("denied uses are never admitted even with an ack", () => {
    const cfg = cfgWith([], {
      profiles: [{ name: "gemini-dead", harness: "gemini-cli", authMode: "subscription", },],
    },);

    expect(useDenialCode("gemini-dead", cfg, ["chat",], NO_ACKS,),).toBe(
      "tos_use_denied:gemini-dead:chat",
    );

    expect(useDenialCode("gemini-dead", cfg, ["chat",], new Set<TosUseClass>(["chat",],),),).toBe(
      "tos_use_denied:gemini-dead:chat",
    );

    expect(useDenialCode("gemini-dead", cfg, ["coding",], NO_ACKS,),).toBeNull();
  });
});

describe("isExcludedFromNonProgramming", () => {
  test("excludes restricted members until binary ack, and always excludes denied uses", () => {
    const cfg = cfgWith([
      instance({ name: "api-p", authMode: "api-key", apiKey: "k", },),
      instance({ name: "sub-p", baseUrl: "https://example.invalid/v1", subscriptionCredentialEnv: "SUB_TOKEN", },),
    ],);

    expect(isExcludedFromNonProgramming("codex", cfg, {},),).toBe(true,);
    expect(isExcludedFromNonProgramming("codex", cfg, { codex: true, },),).toBe(false,);
    expect(isExcludedFromNonProgramming("api-p", cfg, {},),).toBe(false,);
    expect(isExcludedFromNonProgramming("sub-p", cfg, {},),).toBe(true,);
    expect(isExcludedFromNonProgramming("sub-p", cfg, { "sub-p": true, },),).toBe(false,);
  });

  test("a binary ack cannot rescue a restricted member whose use is explicitly denied", () => {
    const cfg = cfgWith([], {
      profiles: [{ name: "gemini-dead", harness: "gemini-cli", authMode: "subscription", },],
    },);

    expect(isExcludedFromNonProgramming("gemini-dead", cfg, { "gemini-dead": true, },),).toBe(true,);
  });
});
