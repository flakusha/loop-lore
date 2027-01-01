// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/load/env.test.ts — Edge cases for env.ts (applyEnvironmentOverrides,
// liftFlatEnvKeys, applyProviderEnvVars).

import { describe, expect, test, } from "bun:test";
import { type Config, PROVIDER_AUTH_MODES, } from "../schema";
import { createConfigSchema, } from "../schema-class";
import { envJsonSchema, } from "../schema-class/env-schema";
import { ENV_MAP, } from "./constants";
import { applyEnvironmentOverrides, applyProviderEnvVars, liftFlatEnvKeys, } from "./env";

// ── Helpers ─────────────────────────────────────────────────

function freshConfig(): Config {
  return structuredClone(createConfigSchema().defaults,) as Config;
}

/** Set env vars; returns a restore fn that puts everything back. */
function withEnv(vars: Record<string, string | undefined>,): () => void {
  const saved = new Map<string, string | undefined>();
  for (const [key, value,] of Object.entries(vars,)) {
    saved.set(key, process.env[key],);
    if (value === undefined) { delete process.env[key]; }
    else { process.env[key] = value; }
  }

  return () => {
    for (const [key, value,] of saved) {
      if (value === undefined) { delete process.env[key]; }
      else { process.env[key] = value; }
    }
  };
}

// ── applyEnvironmentOverrides ────────────────────────────────

describe("applyEnvironmentOverrides", () => {
  test("applies a set env var to its mapped config path", () => {
    const restore = withEnv({ LL_TEST_HOST: "0.0.0.0", },);
    try {
      const config = freshConfig();
      const result = applyEnvironmentOverrides(config, { LL_TEST_HOST: "server.host", },);
      expect(result.server.host,).toBe("0.0.0.0",);
    } finally {
      restore();
    }
  });

  test("leaves config untouched when the env var is unset", () => {
    const restore = withEnv({ LL_TEST_HOST: undefined, },);
    try {
      const config = freshConfig();
      const result = applyEnvironmentOverrides(config, { LL_TEST_HOST: "server.host", },);
      expect(result.server.host,).toBe(config.server.host,);
    } finally {
      restore();
    }
  });

  test("coerces numeric strings to numbers for number-typed paths", () => {
    const restore = withEnv({ LL_TEST_PORT: "8080", },);
    try {
      const result = applyEnvironmentOverrides(freshConfig(), { LL_TEST_PORT: "server.port", },);
      expect(result.server.port,).toBe(8080,);
      expect(typeof result.server.port,).toBe("number",);
    } finally {
      restore();
    }
  });

  test("rejects a malformed numeric env value instead of coercing to 0", () => {
    const restore = withEnv({ LL_TEST_PORT: "nope", },);
    try {
      expect(() => applyEnvironmentOverrides(freshConfig(), { LL_TEST_PORT: "server.port", },)).toThrow(
        /must be a non-negative finite number/,
      );
    } finally {
      restore();
    }
  });

  test("rejects a negative numeric env value", () => {
    const restore = withEnv({ LL_TEST_PORT: "-1", },);
    try {
      expect(() => applyEnvironmentOverrides(freshConfig(), { LL_TEST_PORT: "server.port", },)).toThrow(
        /must be a non-negative finite number/,
      );
    } finally {
      restore();
    }
  });

  test("coerces boolean strings for boolean-typed paths (last write wins)", () => {
    const restore = withEnv({ LL_TEST_A: "true", LL_TEST_B: "false", LL_TEST_C: "1", LL_TEST_D: "0", },);
    try {
      const result = applyEnvironmentOverrides(freshConfig(), {
        LL_TEST_A: "server.trustProxy",
        LL_TEST_B: "server.trustProxy",
        LL_TEST_C: "server.trustProxy",
        LL_TEST_D: "server.trustProxy",
      },);

      expect(result.server.trustProxy,).toBe(false,);
    } finally {
      restore();
    }
  });

  test("rejects a blank numeric env value instead of coercing to 0", () => {
    const restore = withEnv({ LL_TEST_PORT: "", },);
    try {
      expect(() => applyEnvironmentOverrides(freshConfig(), { LL_TEST_PORT: "server.port", },)).toThrow(
        /must be a non-negative finite number/,
      );
    } finally {
      restore();
    }
  });

  test("rejects a negative numeric env value instead of clamping it", () => {
    const restore = withEnv({ LL_TEST_PORT: "-1", },);
    try {
      expect(() => applyEnvironmentOverrides(freshConfig(), { LL_TEST_PORT: "server.port", },)).toThrow(
        /must be a non-negative finite number/,
      );
    } finally {
      restore();
    }
  });

  test("rejects an unrecognized boolean env value", () => {
    const restore = withEnv({ LL_TEST_FLAG: "maybe", },);
    try {
      expect(() => applyEnvironmentOverrides(freshConfig(), { LL_TEST_FLAG: "server.trustProxy", },)).toThrow(
        /Cannot coerce/,
      );
    } finally {
      restore();
    }
  });

  test("applies an empty-string env var (defined, not undefined)", () => {
    const restore = withEnv({ LL_TEST_HOST: "", },);
    try {
      const result = applyEnvironmentOverrides(freshConfig(), { LL_TEST_HOST: "server.host", },);
      expect(result.server.host,).toBe("",);
    } finally {
      restore();
    }
  });

  test("creates missing intermediate path segments", () => {
    const restore = withEnv({ LL_TEST_DEEP: "x", },);
    try {
      const result = applyEnvironmentOverrides(freshConfig(), { LL_TEST_DEEP: "a.b.c", },);
      expect((result as unknown as Record<string, unknown>).a,).toEqual({ b: { c: "x", }, },);
    } finally {
      restore();
    }
  });

  test("does not mutate the input config", () => {
    const restore = withEnv({ LL_TEST_PORT: "9000", },);
    try {
      const config = freshConfig();
      applyEnvironmentOverrides(config, { LL_TEST_PORT: "server.port", },);
      expect(config.server.port,).toBe(3000,);
    } finally {
      restore();
    }
  });

  test("applies multiple env vars in one call", () => {
    const restore = withEnv({ LL_TEST_HOST: "example.com", LL_TEST_PORT: "4321", },);
    try {
      const result = applyEnvironmentOverrides(freshConfig(), {
        LL_TEST_HOST: "server.host",
        LL_TEST_PORT: "server.port",
      },);

      expect(result.server.host,).toBe("example.com",);
      expect(result.server.port,).toBe(4321,);
    } finally {
      restore();
    }
  });

  test("overwrites a scalar intermediate with an object when path descends through it", () => {
    const restore = withEnv({ LL_TEST_DEEP: "v", },);
    try {
      const result = applyEnvironmentOverrides(freshConfig(), { LL_TEST_DEEP: "server.port.child", },);
      expect(result.server.port as unknown as Record<string, unknown>,).toEqual({ child: "v", },);
    } finally {
      restore();
    }
  });

  test("parses JSON-array env values for array-typed federation paths", () => {
    const restore = withEnv({
      FEDERATION_SEEDS: '["http://127.0.0.1:7001"]',
      FEDERATION_PEERS: '[{"origin": "http://127.0.0.1:7001"}]',
    },);

    try {
      const result = applyEnvironmentOverrides(freshConfig(), ENV_MAP,);
      expect(result.federation.seeds,).toEqual(["http://127.0.0.1:7001",],);
      expect(result.federation.peers,).toEqual([{ origin: "http://127.0.0.1:7001", },],);
    } finally {
      restore();
    }
  });

  test("parses comma-list env values for array-typed paths", () => {
    const restore = withEnv({ FEDERATION_WORKLOADOFFLOAD_CLASSES: "image, chat", },);
    try {
      const result = applyEnvironmentOverrides(freshConfig(), ENV_MAP,);
      expect(result.federation.workloadOffload?.classes,).toEqual(["image", "chat",],);
    } finally {
      restore();
    }
  });

  test("rejects malformed JSON for array-typed paths instead of setting a string", () => {
    const restore = withEnv({ FEDERATION_SEEDS: '["http://a"', },);
    try {
      expect(() => applyEnvironmentOverrides(freshConfig(), ENV_MAP,)).toThrow(/Cannot coerce .* to array/,);
    } finally {
      restore();
    }
  });
});

// ── envJsonSchema flat-key types ────────────────────────────

describe("envJsonSchema flat types", () => {
  test("types array, number, boolean and string flat keys from schema defaults", () => {
    const schema = envJsonSchema();
    const props = schema.properties as Record<string, { type: unknown }>;
    expect(props.FEDERATION_SEEDS?.type,).toEqual(["array", "string",],);
    expect(props.FEDERATION_PEERS?.type,).toEqual(["array", "string",],);
    expect(props.SERVER_PORT?.type,).toEqual(["number", "string",],);
    expect(props.FEDERATION_ENABLED?.type,).toEqual(["boolean", "string",],);
    expect(props.MESH_PSK?.type,).toBe("string",);
    expect(schema.type,).toBe("object",);
  });
});

// ── liftFlatEnvKeys ─────────────────────────────────────────

describe("liftFlatEnvKeys", () => {
  test("returns an empty object for null input", () => {
    expect(liftFlatEnvKeys(null, { FOO: "a.b", },),).toEqual({},);
  });

  test("lifts a flat key to its nested path and removes the flat key", () => {
    const parsed = { TELEMETRY_PII_SECRET: "s3cr3t", };
    const result = liftFlatEnvKeys(parsed, { TELEMETRY_PII_SECRET: "observability.telemetry.piiSecret", },);
    expect(result,).toEqual({ observability: { telemetry: { piiSecret: "s3cr3t", }, }, },);
    expect("TELEMETRY_PII_SECRET" in (result as Record<string, unknown>),).toBe(false,);
  });

  test("nested key already present wins; flat key is still removed", () => {
    const parsed = {
      TELEMETRY_PII_SECRET: "flat-value",
      observability: { telemetry: { piiSecret: "nested-value", }, },
    };

    const result = liftFlatEnvKeys(parsed, { TELEMETRY_PII_SECRET: "observability.telemetry.piiSecret", },);
    expect((result as Record<string, unknown>).observability,).toEqual({ telemetry: { piiSecret: "nested-value", }, },);
    expect("TELEMETRY_PII_SECRET" in (result as Record<string, unknown>),).toBe(false,);
  });

  test("skips flat keys whose value is an object (parsed YAML mapping)", () => {
    const parsed = { FOO: { nested: "mapping", }, other: "x", };
    const result = liftFlatEnvKeys(parsed, { FOO: "a.b", },);
    expect(result,).toBe(parsed,);
    expect(parsed.FOO,).toEqual({ nested: "mapping", },);
  });

  test("skips flat keys that are absent", () => {
    const parsed = { other: "x", };
    const result = liftFlatEnvKeys(parsed, { MISSING: "a.b", },);
    expect(result,).toEqual({ other: "x", },);
  });

  test("lifts an empty-string flat value", () => {
    const parsed = { FOO: "", };
    const result = liftFlatEnvKeys(parsed, { FOO: "a.b", },);
    expect((result as Record<string, unknown>).a,).toEqual({ b: "", },);
  });

  test("mutates and returns the same object reference", () => {
    const parsed = { FOO: "v", };
    const result = liftFlatEnvKeys(parsed, { FOO: "a", },);
    expect(result,).toBe(parsed,);
    expect((parsed as Record<string, unknown>).a,).toBe("v",);
  });

  test("passes a non-object parsed value through unchanged", () => {
    const result = liftFlatEnvKeys("scalar" as unknown as Record<string, unknown>, { FOO: "a", },);
    expect(result as unknown as string,).toBe("scalar",);
  });
});

// ── applyProviderEnvVars ────────────────────────────────────

describe("applyProviderEnvVars", () => {
  test("no-op when LLM_PROVIDER_BASE_URL is unset", () => {
    const restore = withEnv({ LLM_PROVIDER_BASE_URL: undefined, },);
    try {
      const config = freshConfig();
      const before = config.generation.providers.openaiCompatible.length;
      const defaultBefore = config.generation.defaultProvider;
      applyProviderEnvVars(config,);
      expect(config.generation.providers.openaiCompatible.length,).toBe(before,);
      expect(config.generation.defaultProvider,).toBe(defaultBefore,);
    } finally {
      restore();
    }
  });

  test("creates a provider with defaults when only BASE_URL is set", () => {
    const restore = withEnv({ LLM_PROVIDER_BASE_URL: "http://localhost:1234/v1", },);
    try {
      const config = freshConfig();
      applyProviderEnvVars(config,);
      const providers = config.generation.providers.openaiCompatible;
      expect(providers.length,).toBe(1,);
      expect(providers[0],).toMatchObject({
        name: "default",
        label: "Default Provider",
        baseUrl: "http://localhost:1234/v1",
        apiKey: undefined,
        model: "default",
        timeout: 30_000,
        retries: 3,
        allowUserApiKey: true,
        models: {},
      },);

      expect(config.generation.defaultProvider,).toBe("default",);
    } finally {
      restore();
    }
  });

  test("repeated application stays idempotent (hot reload runs loadConfig again)", () => {
    const restore = withEnv({ LLM_PROVIDER_BASE_URL: "http://localhost:1234/v1", },);
    try {
      const config = freshConfig();
      applyProviderEnvVars(config,);
      applyProviderEnvVars(config,);
      const providers = config.generation.providers.openaiCompatible;
      expect(providers.length,).toBe(1,);
      expect(providers[0]?.baseUrl,).toBe("http://localhost:1234/v1",);
    } finally {
      restore();
    }
  });

  test("applies all LLM_PROVIDER_* env vars", () => {
    const restore = withEnv({
      LLM_PROVIDER_BASE_URL: "http://llm:8080/v1",
      LLM_PROVIDER_NAME: "custom",
      LLM_PROVIDER_LABEL: "Custom LLM",
      LLM_PROVIDER_API_KEY: "sk-test",
      LLM_PROVIDER_MODEL: "gpt-x",
      LLM_PROVIDER_TIMEOUT: "5000",
      LLM_PROVIDER_RETRIES: "7",
      LLM_PROVIDER_ALLOW_USER_KEY: "false",
    },);

    try {
      const config = freshConfig();
      applyProviderEnvVars(config,);
      expect(config.generation.providers.openaiCompatible[0],).toMatchObject({
        name: "custom",
        label: "Custom LLM",
        baseUrl: "http://llm:8080/v1",
        apiKey: "sk-test",
        model: "gpt-x",
        timeout: 5000,
        retries: 7,
        allowUserApiKey: false,
      },);

      expect(config.generation.defaultProvider,).toBe("custom",);
    } finally {
      restore();
    }
  });

  test("subscription auth mode + credential env NAME load; credential value stays out of config", () => {
    const restore = withEnv({
      LLM_PROVIDER_BASE_URL: "http://llm:8080/v1",
      LLM_PROVIDER_NAME: "sub-prov",
      LLM_PROVIDER_AUTH_MODE: "subscription",
      LLM_PROVIDER_SUBSCRIPTION_CREDENTIAL_ENV: "MY_SUB_TOKEN",
      MY_SUB_TOKEN: "super-secret-sub-value",
    },);

    try {
      const config = freshConfig();
      applyProviderEnvVars(config,);
      const provider = config.generation.providers.openaiCompatible.find((p,) => p.name === "sub-prov");
      expect(provider,).toMatchObject({ authMode: "subscription", subscriptionCredentialEnv: "MY_SUB_TOKEN", },);
      expect(JSON.stringify(config.generation.providers,),).not.toContain("super-secret-sub-value",);
    } finally {
      restore();
    }
  });

  test("unknown LLM_PROVIDER_AUTH_MODE fails config load", () => {
    const restore = withEnv({
      LLM_PROVIDER_BASE_URL: "http://llm:8080/v1",
      LLM_PROVIDER_AUTH_MODE: "bogus-mode",
    },);

    try {
      const config = freshConfig();
      expect(() => applyProviderEnvVars(config,)).toThrow(/LLM_PROVIDER_AUTH_MODE/,);
    } finally {
      restore();
    }
  });

  test("falls back to defaults for non-numeric TIMEOUT and RETRIES", () => {
    const restore = withEnv({
      LLM_PROVIDER_BASE_URL: "http://localhost/v1",
      LLM_PROVIDER_TIMEOUT: "not-a-number",
      LLM_PROVIDER_RETRIES: "NaN-ish",
    },);

    try {
      const config = freshConfig();
      applyProviderEnvVars(config,);
      expect(config.generation.providers.openaiCompatible[0]?.timeout,).toBe(30_000,);
      expect(config.generation.providers.openaiCompatible[0]?.retries,).toBe(3,);
    } finally {
      restore();
    }
  });

  test("falls back for non-finite or negative TIMEOUT and RETRIES", () => {
    const restore = withEnv({
      LLM_PROVIDER_BASE_URL: "http://localhost/v1",
      LLM_PROVIDER_TIMEOUT: "Infinity",
      LLM_PROVIDER_RETRIES: "-3",
    },);

    try {
      const config = freshConfig();
      applyProviderEnvVars(config,);
      expect(config.generation.providers.openaiCompatible[0]?.timeout,).toBe(30_000,);
      expect(config.generation.providers.openaiCompatible[0]?.retries,).toBe(3,);
    } finally {
      restore();
    }
  });

  test("allowUserApiKey stays true when LLM_PROVIDER_ALLOW_USER_KEY is unset", () => {
    const restore = withEnv({
      LLM_PROVIDER_BASE_URL: "http://localhost/v1",
      LLM_PROVIDER_ALLOW_USER_KEY: undefined,
    },);

    try {
      const config = freshConfig();
      applyProviderEnvVars(config,);
      expect(config.generation.providers.openaiCompatible[0]?.allowUserApiKey,).toBe(true,);
    } finally {
      restore();
    }
  });

  test.each(["true", "1", "on", "yes", "TRUE", " yes ",],)(
    "allowUserApiKey is true for the enabling spelling %p",
    (value,) => {
      const restore = withEnv({
        LLM_PROVIDER_BASE_URL: "http://localhost/v1",
        LLM_PROVIDER_ALLOW_USER_KEY: value,
      },);

      try {
        const config = freshConfig();
        applyProviderEnvVars(config,);
        expect(config.generation.providers.openaiCompatible[0]?.allowUserApiKey,).toBe(true,);
      } finally {
        restore();
      }
    },
  );

  test.each(["false", "0", "off", "no", "OFF", " no ", "maybe", "",],)(
    "allowUserApiKey is false for the disabling or unrecognised spelling %p",
    (value,) => {
      const restore = withEnv({
        LLM_PROVIDER_BASE_URL: "http://localhost/v1",
        LLM_PROVIDER_ALLOW_USER_KEY: value,
      },);

      try {
        const config = freshConfig();
        applyProviderEnvVars(config,);
        expect(config.generation.providers.openaiCompatible[0]?.allowUserApiKey,).toBe(false,);
      } finally {
        restore();
      }
    },
  );

  test("LLM_DEFAULT_PROVIDER sets defaultProvider when none exists", () => {
    const restore = withEnv({ LLM_PROVIDER_BASE_URL: "http://localhost/v1", LLM_DEFAULT_PROVIDER: "other", },);
    try {
      const config = freshConfig();
      applyProviderEnvVars(config,);
      expect(config.generation.defaultProvider,).toBe("other",);
    } finally {
      restore();
    }
  });

  test("existing defaultProvider wins over LLM_DEFAULT_PROVIDER", () => {
    const restore = withEnv({ LLM_PROVIDER_BASE_URL: "http://localhost/v1", LLM_DEFAULT_PROVIDER: "other", },);
    try {
      const config = freshConfig();
      config.generation.defaultProvider = "preexisting";
      applyProviderEnvVars(config,);
      expect(config.generation.defaultProvider,).toBe("preexisting",);
    } finally {
      restore();
    }
  });

  test("appends to an existing providers array instead of replacing it", () => {
    const restore = withEnv({ LLM_PROVIDER_BASE_URL: "http://localhost/v1", },);
    try {
      const config = freshConfig();
      config.generation.providers.openaiCompatible.push({
        name: "preexisting",
        label: "Pre",
        baseUrl: "http://old/v1",
        apiKey: undefined,
        model: "old-model",
        timeout: 1000,
        retries: 1,
        allowUserApiKey: false,
        models: {},
      },);

      applyProviderEnvVars(config,);
      expect(config.generation.providers.openaiCompatible.length,).toBe(2,);
      expect(config.generation.providers.openaiCompatible[0]?.name,).toBe("preexisting",);
      expect(config.generation.providers.openaiCompatible[1]?.name,).toBe("default",);
    } finally {
      restore();
    }
  });
});

// ── Documented auth-secret env names (BUG-fix-config-wire-auth-jwt-secret-
// auth-csrf-secret-env-names-d): docs/error strings instruct AUTH_JWT_SECRET /
// AUTH_CSRF_SECRET; the auto-generated legacy spellings must keep working and
// the documented names must win when both are set.
describe("documented auth secret env names", () => {
  test("documented ENV_MAP entries point at the auth secret paths", () => {
    expect(ENV_MAP.AUTH_JWT_SECRET,).toBe("auth.jwtSecret",);
    expect(ENV_MAP.AUTH_CSRF_SECRET,).toBe("auth.csrfSecret",);
    // Legacy auto-generated spellings stay as aliases.
    expect(ENV_MAP.AUTH_JWTSECRET,).toBe("auth.jwtSecret",);
    expect(ENV_MAP.AUTH_CSRFSECRET,).toBe("auth.csrfSecret",);
  });

  test("setting only the documented spellings populates the auth secrets", () => {
    const restore = withEnv({ AUTH_JWT_SECRET: "a".repeat(48,), AUTH_CSRF_SECRET: "b".repeat(48,), },);
    try {
      const result = applyEnvironmentOverrides(freshConfig(), ENV_MAP,);
      expect(result.auth.jwtSecret,).toBe("a".repeat(48,),);
      expect(result.auth.csrfSecret,).toBe("b".repeat(48,),);
    } finally {
      restore();
    }
  });

  test("legacy spellings still populate the auth secrets", () => {
    const restore = withEnv({ AUTH_JWTSECRET: "c".repeat(48,), AUTH_CSRFSECRET: "d".repeat(48,), },);
    try {
      const result = applyEnvironmentOverrides(freshConfig(), ENV_MAP,);
      expect(result.auth.jwtSecret,).toBe("c".repeat(48,),);
      expect(result.auth.csrfSecret,).toBe("d".repeat(48,),);
    } finally {
      restore();
    }
  });

  test("documented spelling wins when both spellings are set", () => {
    const restore = withEnv({
      AUTH_JWTSECRET: "legacy-secret-value",
      AUTH_JWT_SECRET: "documented-secret-value",
      AUTH_CSRFSECRET: "legacy-csrf-value",
      AUTH_CSRF_SECRET: "documented-csrf-value",
    },);

    try {
      const result = applyEnvironmentOverrides(freshConfig(), ENV_MAP,);
      expect(result.auth.jwtSecret,).toBe("documented-secret-value",);
      expect(result.auth.csrfSecret,).toBe("documented-csrf-value",);
    } finally {
      restore();
    }
  });
});

describe("JWT issuer env name", () => {
  test("AUTH_JWT_ISSUER maps onto auth.jwtIssuer", () => {
    expect(ENV_MAP.AUTH_JWT_ISSUER,).toBe("auth.jwtIssuer",);
  });

  test("setting AUTH_JWT_ISSUER yields the same effective AuthConfig value as the old env read", () => {
    const restore = withEnv({ AUTH_JWT_ISSUER: "loop-lore", },);
    try {
      const result = applyEnvironmentOverrides(freshConfig(), ENV_MAP,);
      expect(result.auth.jwtIssuer,).toBe("loop-lore",);
    } finally {
      restore();
    }
  });

  test("auth.jwtIssuer defaults to the legacy-mode empty string", () => {
    expect(freshConfig().auth.jwtIssuer,).toBe("",);
  });
});

describe("LLM_PROVIDER_AUTH_MODE contract (PROVIDER_AUTH_MODES frozen list)", () => {
  test("PROVIDER_AUTH_MODES is exactly the shipped three-mode list, in order", () => {
    expect([...PROVIDER_AUTH_MODES,],).toEqual(["api-key", "subscription", "subscription-signin",],);
  });

  test("each listed mode is accepted and lands on the provider", () => {
    for (const mode of PROVIDER_AUTH_MODES) {
      const restore = withEnv({
        LLM_PROVIDER_BASE_URL: "http://llm:8080/v1",
        LLM_PROVIDER_AUTH_MODE: mode,
      },);

      try {
        const config = freshConfig();
        applyProviderEnvVars(config,);
        expect(config.generation.providers.openaiCompatible[0]?.authMode,).toBe(mode,);
      } finally {
        restore();
      }
    }
  });

  test("mode matching normalizes case but never admits other spellings", () => {
    const restore = withEnv({
      LLM_PROVIDER_BASE_URL: "http://llm:8080/v1",
      LLM_PROVIDER_AUTH_MODE: " Subscription ",
    },);

    try {
      const config = freshConfig();
      applyProviderEnvVars(config,);
      expect(config.generation.providers.openaiCompatible[0]?.authMode,).toBe("subscription",);
    } finally {
      restore();
    }
  });

  test("an unlisted value is rejected with the exact error text (fails closed)", () => {
    const restore = withEnv({
      LLM_PROVIDER_BASE_URL: "http://llm:8080/v1",
      LLM_PROVIDER_AUTH_MODE: "bogus",
    },);

    try {
      expect(() => applyProviderEnvVars(freshConfig(),)).toThrow(
        'LLM_PROVIDER_AUTH_MODE: unknown auth mode "bogus". Expected one of: api-key, subscription, subscription-signin',
      );
    } finally {
      restore();
    }
  });

  test("case sensitivity: letter-case is normalized away, other spellings still fail", () => {
    // The env loader lowercases and trims before matching, so "Api-Key" is
    // admitted; underscore/no-dash spellings are not in the list and fail.
    for (const [mode, ok,] of [["Api-Key", true,], ["API_KEY", false,], ["apiKey", false,],] as const) {
      const restore = withEnv({
        LLM_PROVIDER_BASE_URL: "http://llm:8080/v1",
        LLM_PROVIDER_AUTH_MODE: mode,
      },);

      try {
        const config = freshConfig();
        if (ok) {
          applyProviderEnvVars(config,);
          expect(config.generation.providers.openaiCompatible[0]?.authMode,).toBe("api-key",);
        } else {
          expect(() => applyProviderEnvVars(config,)).toThrow(/unknown auth mode/,);
        }
      } finally {
        restore();
      }
    }
  });

  test("empty string is a present-but-unrecognised value and fails closed", () => {
    const restore = withEnv({
      LLM_PROVIDER_BASE_URL: "http://llm:8080/v1",
      LLM_PROVIDER_AUTH_MODE: "",
    },);

    try {
      expect(() => applyProviderEnvVars(freshConfig(),)).toThrow(/unknown auth mode ""/,);
    } finally {
      restore();
    }
  });

  test("unset authMode leaves the provider unproven (authMode undefined)", () => {
    const restore = withEnv({
      LLM_PROVIDER_BASE_URL: "http://llm:8080/v1",
      LLM_PROVIDER_AUTH_MODE: undefined,
    },);

    try {
      const config = freshConfig();
      applyProviderEnvVars(config,);
      expect(config.generation.providers.openaiCompatible[0]?.authMode,).toBeUndefined();
    } finally {
      restore();
    }
  });
});
