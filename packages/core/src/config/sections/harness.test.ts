// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * harness.acp config section tests: defaults, semantic validation, and the
 * JSON-schema gate. Pure — no subprocess, no shared state (parallel-safe).
 */
import { describe, expect, it, } from "bun:test";
import { fileURLToPath, } from "node:url";
import { jsonSchema, } from "../schema-class/json-schema";
import type { HarnessAcpConfig, HarnessQueueConfig, } from "../schema/harness";
import {
  HARNESS_AUTH_MODES,
  HARNESS_FLAVORS,
  HARNESS_TRANSPORTS,
  HarnessFsRootRequiredError,
} from "../schema/harness";
import {
  HARNESS_DEFAULT_COOLDOWN_MS,
  HARNESS_DEFAULT_MAX_CONSECUTIVE_FAILURES,
  HARNESS_DEFAULTS,
  HARNESS_QUEUE_MAX_CONCURRENT_CEILING,
  HARNESS_QUEUE_RATE_LIMIT_DEFAULTS,
  harnessMeta,
  HarnessSection,
  isConcreteModelId,
  validateAcpProfiles,
  validateHarnessQueue,
  validateHarnessTranscripts,
} from "./harness";

/** A minimal valid profile for mutation in tests. */
function profile(overrides: Record<string, unknown> = {},): Record<string, unknown> {
  return {
    name: "p1",
    command: ["omp", "acp",],
    tiers: { good: { model: "zai/glm-5.3", capabilities: ["tools",], }, },
    sandboxRoot: process.cwd(),
    ...overrides,
  };
}

/** Build an acp block. */
function acp(profiles: unknown[], enabled = true,): HarnessAcpConfig {
  return { enabled, profiles: profiles as HarnessAcpConfig["profiles"], };
}

describe("harness.acp config section", () => {
  it("defaults to disabled with no profiles", () => {
    expect(HARNESS_DEFAULTS,).toEqual({
      acp: { enabled: false, profiles: [], },
      repoAccess: { enabled: false, },
      transcripts: {
        enabled: false,
        maxBytes: 1024 * 1024,
        maxTurns: 200,
        redaction: { mode: "strict", redactSecrets: true, redactAbsoluteHomePaths: true, },
        sources: [],
      },
      queue: {
        maxConcurrent: 2,
        rateLimit: {
          urgent: {
            enabled: true,
            maxAttempts: 3,
            baseDelayMs: 500,
            maxDelayMs: 5000,
            jitterRatio: 0.2,
            respectResetAt: true,
            maxTotalWaitMs: 15000,
          },
          normal: {
            enabled: true,
            maxAttempts: 3,
            baseDelayMs: 1000,
            maxDelayMs: 30000,
            jitterRatio: 0.2,
            respectResetAt: true,
            maxTotalWaitMs: 120000,
          },
          background: {
            enabled: true,
            maxAttempts: 4,
            baseDelayMs: 2000,
            maxDelayMs: 120000,
            jitterRatio: 0.2,
            respectResetAt: true,
            maxTotalWaitMs: 600000,
          },
        },
      },
    },);
  });

  it("validates harness.queue maxConcurrent and rate-limit policy", () => {
    expect(() => validateHarnessQueue(undefined,)).not.toThrow();
    expect(() => validateHarnessQueue(structuredClone(HARNESS_DEFAULTS.queue,),)).not.toThrow();
    expect(() => validateHarnessQueue({ ...structuredClone(HARNESS_DEFAULTS.queue,), maxConcurrent: 0, } as never,))
      .toThrow(/maxConcurrent/,);

    expect(
      () =>
        validateHarnessQueue({
          ...structuredClone(HARNESS_DEFAULTS.queue,),
          maxConcurrent: HARNESS_QUEUE_MAX_CONCURRENT_CEILING + 1,
        } as never,),
    ).toThrow(/maxConcurrent/,);

    const bad = structuredClone(HARNESS_DEFAULTS.queue,)!;
    bad.rateLimit.normal.maxAttempts = 0;
    expect(() => validateHarnessQueue(bad,)).toThrow(/maxAttempts/,);

    const badJitter = structuredClone(HARNESS_DEFAULTS.queue,)!;
    badJitter.rateLimit.urgent.jitterRatio = 2;
    expect(() => validateHarnessQueue(badJitter,)).toThrow(/jitterRatio/,);

    const badDelay = structuredClone(HARNESS_DEFAULTS.queue,)!;
    badDelay.rateLimit.background.baseDelayMs = 10;
    badDelay.rateLimit.background.maxDelayMs = 1;
    expect(() => validateHarnessQueue(badDelay,)).toThrow(/baseDelayMs/,);
  });

  it("accepts maxConcurrent at the hard ceiling and rejects one above it", () => {
    const defaultQueue = HARNESS_DEFAULTS.queue;
    if (!defaultQueue) { throw new Error("HARNESS_DEFAULTS.queue is required",); }
    const atCeiling = {
      ...structuredClone(defaultQueue,),
      maxConcurrent: HARNESS_QUEUE_MAX_CONCURRENT_CEILING,
    };

    expect(() => validateHarnessQueue(atCeiling,)).not.toThrow();
    expect(() => validateHarnessQueue({ ...atCeiling, maxConcurrent: atCeiling.maxConcurrent + 1, },)).toThrow(
      `harness.queue.maxConcurrent must be an integer between 1 and ${HARNESS_QUEUE_MAX_CONCURRENT_CEILING}`,
    );
  });

  it("rejects malformed queue rate-limit policies", () => {
    expect(() => validateHarnessQueue({ maxConcurrent: 2, rateLimit: null, } as never,)).toThrow(
      /rateLimit must be an object/,
    );

    const withQueue = (mutate: (queue: HarnessQueueConfig,) => void,): HarnessQueueConfig => {
      const queue = structuredClone(HARNESS_DEFAULTS.queue,);
      if (!queue) { throw new Error("HARNESS_DEFAULTS.queue is required",); }
      mutate(queue,);
      return queue;
    };

    expect(() =>
      validateHarnessQueue(withQueue((queue,) => {
        delete (queue.rateLimit as Partial<HarnessQueueConfig["rateLimit"]>).urgent;
      },),)
    ).toThrow(/rateLimit\.urgent must be an object/,);

    expect(() =>
      validateHarnessQueue(withQueue((queue,) => {
        queue.rateLimit.normal.enabled = "yes" as never;
      },),)
    ).toThrow(/enabled must be a boolean/,);

    expect(() =>
      validateHarnessQueue(withQueue((queue,) => {
        queue.rateLimit.normal.baseDelayMs = -1;
      },),)
    ).toThrow(/baseDelayMs must be a non-negative integer/,);

    expect(() =>
      validateHarnessQueue(withQueue((queue,) => {
        queue.rateLimit.normal.maxDelayMs = -1;
      },),)
    ).toThrow(/maxDelayMs must be a non-negative integer/,);

    expect(() =>
      validateHarnessQueue(withQueue((queue,) => {
        queue.rateLimit.normal.respectResetAt = "yes" as never;
      },),)
    ).toThrow(/respectResetAt must be a boolean/,);

    expect(() =>
      validateHarnessQueue(withQueue((queue,) => {
        queue.rateLimit.normal.maxTotalWaitMs = -1;
      },),)
    ).toThrow(/maxTotalWaitMs must be a non-negative integer/,);
  });

  it("rate-limit defaults validate per urgency class and stay unaliased", () => {
    for (const urgency of ["urgent", "normal", "background",] as const) {
      const policy = HARNESS_QUEUE_RATE_LIMIT_DEFAULTS[urgency];
      expect(policy.enabled,).toBe(true,);
      expect(policy.baseDelayMs,).toBeLessThanOrEqual(policy.maxDelayMs,);
      expect(policy.maxTotalWaitMs,).toBeGreaterThanOrEqual(policy.maxDelayMs,);
    }

    expect(() =>
      validateHarnessQueue({
        maxConcurrent: 2,
        rateLimit: structuredClone(HARNESS_QUEUE_RATE_LIMIT_DEFAULTS,),
      },)
    ).not.toThrow();

    const defaultQueue = HARNESS_DEFAULTS.queue;
    if (!defaultQueue) { throw new Error("HARNESS_DEFAULTS.queue is required",); }
    expect(defaultQueue.rateLimit,).toEqual(HARNESS_QUEUE_RATE_LIMIT_DEFAULTS,);

    const section = new HarnessSection({},);
    const sectionQueue = section.queue;
    if (!sectionQueue) { throw new Error("HarnessSection.queue is required",); }
    sectionQueue.rateLimit.normal.maxAttempts = 1;
    expect(HARNESS_QUEUE_RATE_LIMIT_DEFAULTS.normal.maxAttempts,).toBe(3,);
  });

  it("section class applies overrides", () => {
    const section = new HarnessSection({ acp: { enabled: true, profiles: [], }, },);
    expect(section.acp.enabled,).toBe(true,);
  });

  it("repoAccess defaults to disabled even when the file omits the section", () => {
    const section = new HarnessSection({},);
    expect(section.repoAccess,).toEqual({ enabled: false, },);
    const enabled = new HarnessSection({ repoAccess: { enabled: true, }, },);
    expect(enabled.repoAccess?.enabled,).toBe(true,);
  });

  it("isConcreteModelId accepts provider/id and rejects aliases", () => {
    expect(isConcreteModelId("zai/glm-5.3",),).toBe(true,);
    expect(isConcreteModelId("@smol",),).toBe(false,);
    expect(isConcreteModelId("plain",),).toBe(false,);
    expect(isConcreteModelId("a/b/c",),).toBe(false,);
    expect(isConcreteModelId("",),).toBe(false,);
  });

  it("validation is skipped while disabled", () => {
    expect(() => validateAcpProfiles(acp([], false,),)).not.toThrow();
  });

  it("accepts a valid profile list", () => {
    expect(() => validateAcpProfiles(acp([profile(),],),)).not.toThrow();
  });

  it("rejects duplicate profile names", () => {
    expect(() => validateAcpProfiles(acp([profile(), profile({ name: "p1", },),],),)).toThrow(
      /duplicate profile name/,
    );
  });

  it("accepts omitted transport and explicit acp", () => {
    expect(() => validateAcpProfiles(acp([profile(),],),)).not.toThrow();
    expect(() => validateAcpProfiles(acp([profile({ transport: "acp", },),],),)).not.toThrow();
  });

  it("rejects unimplemented transports", () => {
    expect(() => validateAcpProfiles(acp([profile({ transport: "sdk", },),],),)).toThrow(
      /transport "sdk" is not implemented/,
    );

    expect(() => validateAcpProfiles(acp([profile({ transport: "websocket", },),],),)).toThrow(
      /is not implemented/,
    );
  });

  it("reserves default as an alias, not a profile name", () => {
    expect(() => validateAcpProfiles(acp([profile({ name: "default", },),],),)).toThrow(
      /default is reserved for implicit failover/,
    );
  });

  it("rejects unknown tier keys", () => {
    const p = profile();
    (p.tiers as Record<string, unknown>).weird = { model: "a/b", capabilities: [], };
    expect(() => validateAcpProfiles(acp([p,],),)).toThrow(/unknown tier key "weird"/,);
  });

  it("rejects non-provider/id models", () => {
    const p = profile();
    (p.tiers as Record<string, unknown>).good = { model: "@smol", capabilities: [], };
    expect(() => validateAcpProfiles(acp([p,],),)).toThrow(/provider\/id/,);
  });

  it("rejects unknown capability flags", () => {
    const p = profile();
    (p.tiers as Record<string, unknown>).good = { model: "a/b", capabilities: ["bogus",], };
    expect(() => validateAcpProfiles(acp([p,],),)).toThrow(/capabilities/,);
  });

  it("rejects an empty command argv", () => {
    expect(() => validateAcpProfiles(acp([profile({ command: [], },),],),)).toThrow(/command/,);
  });

  it("rejects an unknown harness flavor", () => {
    expect(() => validateAcpProfiles(acp([profile({ harness: "bedrock", },),],),)).toThrow(
      /unknown harness flavor/,
    );
  });

  it("accepts a known harness flavor and omits-defaults to omp", () => {
    expect(() => validateAcpProfiles(acp([profile({ harness: "opencode", },), profile({ name: "p2", },),],),)).not
      .toThrow();
  });

  it("accepts every shipped flavor and still refuses an unshipped one", () => {
    expect(HARNESS_FLAVORS.slice(0, 7,),).toEqual([
      "omp",
      "opencode",
      "codex",
      "claude-code",
      "hermes",
      "openclaw",
      "antigravity",
    ],);

    for (const flavor of HARNESS_FLAVORS) {
      expect(() => validateAcpProfiles(acp([profile({ harness: flavor, },),],),)).not.toThrow();
    }

    expect(() => validateAcpProfiles(acp([profile({ harness: "bedrock", },),],),)).toThrow(
      /unknown harness flavor/,
    );
  });

  it("accepts strategy failover", () => {
    expect(() => validateAcpProfiles(acp([profile({ strategy: "failover", },),],),)).not.toThrow();
  });

  it("rejects an unimplemented strategy (best-of/split)", () => {
    expect(() => validateAcpProfiles(acp([profile({ strategy: "best-of", },),],),)).toThrow(
      /strategy "best-of" is not implemented/,
    );

    expect(() => validateAcpProfiles(acp([profile({ strategy: "split", },),],),)).toThrow(
      /strategy "split" is not implemented/,
    );
  });

  it("json-schema meta exposes the harness flavor and transport enums", () => {
    const section = harnessMeta.properties.acp as { properties?: Record<string, unknown> };
    const profiles = section.properties?.profiles as
      | { items?: { properties?: Record<string, { enum?: string[]; default?: string }> } }
      | undefined;

    const flavor = profiles?.items?.properties?.harness;
    expect(flavor?.enum,).toEqual([...HARNESS_FLAVORS,],);
    expect(flavor?.default,).toBe("omp",);

    const transport = profiles?.items?.properties?.transport;
    expect(transport?.enum,).toEqual([...HARNESS_TRANSPORTS,],);
    expect(transport?.default,).toBe("acp",);
  });

  it("rejects non-positive limits", () => {
    expect(() => validateAcpProfiles(acp([profile({ limits: { rpm: 0, }, },),],),)).toThrow(/limits\.rpm/,);
  });

  it("tosGrayzoneAcknowledged is absent by default (defaults unchanged)", () => {
    expect(HARNESS_DEFAULTS.acp.profiles,).toEqual([],);
    const p = profile() as { tosGrayzoneAcknowledged?: unknown };
    expect("tosGrayzoneAcknowledged" in p ? p.tosGrayzoneAcknowledged : undefined,).toBeUndefined();
    expect(() => validateAcpProfiles(acp([profile(),],),)).not.toThrow();
  });

  it("accepts tosGrayzoneAcknowledged true", () => {
    expect(() => validateAcpProfiles(acp([profile({ tosGrayzoneAcknowledged: true, },),],),)).not.toThrow();
  });

  it("accepts tosGrayzoneAcknowledged false", () => {
    expect(() => validateAcpProfiles(acp([profile({ tosGrayzoneAcknowledged: false, },),],),)).not.toThrow();
  });

  it("rejects a non-boolean tosGrayzoneAcknowledged", () => {
    expect(() => validateAcpProfiles(acp([profile({ tosGrayzoneAcknowledged: "yes", },),],),)).toThrow(
      /tosGrayzoneAcknowledged must be a boolean/,
    );

    expect(() => validateAcpProfiles(acp([profile({ tosGrayzoneAcknowledged: 1, },),],),)).toThrow(
      /tosGrayzoneAcknowledged must be a boolean/,
    );

    expect(() => validateAcpProfiles(acp([profile({ tosGrayzoneAcknowledged: null, },),],),)).toThrow(
      /tosGrayzoneAcknowledged must be a boolean/,
    );
  });

  it("tosGrayzoneAcknowledged is scoped per profile", () => {
    const flagged = profile({ name: "flagged", tosGrayzoneAcknowledged: true, },);
    const plain = profile({ name: "plain", },);
    expect(() => validateAcpProfiles(acp([flagged, plain,],),)).not.toThrow();
    expect((flagged as { tosGrayzoneAcknowledged?: boolean }).tosGrayzoneAcknowledged,).toBe(true,);
    expect((plain as { tosGrayzoneAcknowledged?: boolean }).tosGrayzoneAcknowledged,).toBeUndefined();
  });

  it("accepts a non-empty generationProvider", () => {
    expect(() => validateAcpProfiles(acp([profile({ generationProvider: "my-instance", },),],),)).not.toThrow();
  });

  it("rejects an empty or non-string generationProvider", () => {
    expect(() => validateAcpProfiles(acp([profile({ generationProvider: "", },),],),)).toThrow(
      /generationProvider must be a non-empty string/,
    );

    expect(() => validateAcpProfiles(acp([profile({ generationProvider: 1, },),],),)).toThrow(
      /generationProvider must be a non-empty string/,
    );
  });

  it("accepts a known authMode", () => {
    expect(() => validateAcpProfiles(acp([profile({ authMode: "api-key", },),],),)).not.toThrow();
    expect(() => validateAcpProfiles(acp([profile({ authMode: "subscription", },),],),)).not.toThrow();
  });

  it("rejects an unknown authMode", () => {
    expect(() => validateAcpProfiles(acp([profile({ authMode: "bogus-mode", },),],),)).toThrow(
      /unknown authMode "bogus-mode"/,
    );
  });

  it("accepts a sandboxRoot that is an existing directory", () => {
    expect(() => validateAcpProfiles(acp([profile({ sandboxRoot: process.cwd(), },),],),)).not.toThrow();
  });

  it("rejects a sandboxRoot that does not exist", () => {
    expect(() => validateAcpProfiles(acp([profile({ sandboxRoot: "/nope/not/here", },),],),)).toThrow(
      /does not exist/,
    );
  });

  it("rejects a sandboxRoot that is not a directory", () => {
    expect(() => validateAcpProfiles(acp([profile({ sandboxRoot: fileURLToPath(import.meta.url,), },),],),)).toThrow(
      /is not a directory/,
    );
  });

  it("rejects a sandboxRoot carrying traversal", () => {
    expect(() => validateAcpProfiles(acp([profile({ sandboxRoot: "/tmp/../etc", },),],),)).toThrow(/traversal/,);
  });

  it("rejects an empty sandboxRoot", () => {
    expect(() => validateAcpProfiles(acp([profile({ sandboxRoot: "  ", },),],),)).toThrow(/non-empty path/,);
  });

  it("requires sandboxRoot for an fs-capable profile", () => {
    expect(() => validateAcpProfiles(acp([profile({ sandboxRoot: undefined, },),],),)).toThrow(
      HarnessFsRootRequiredError,
    );
  });

  it("leaves a non-fs profile without a root unchanged", () => {
    expect(() => validateAcpProfiles(acp([profile({ sandboxRoot: undefined, fs: false, },),],),)).not.toThrow();
  });

  it("requires an absolute bwrapPath when confinement is configured", () => {
    expect(() => validateAcpProfiles(acp([profile({ bwrapPath: "bwrap", },),],),)).toThrow(/absolute path/,);
    expect(() => validateAcpProfiles(acp([profile({ bwrapPath: "/usr/bin/bwrap", },),],),)).not.toThrow();
  });

  it("json-schema meta documents sandboxRoot", () => {
    const prop = harnessMeta.properties.acp.properties.profiles.items.properties.sandboxRoot;
    expect(prop.type,).toBe("string",);
    expect(prop.description,).toMatch(/No process\.cwd\(\) fallback/,);
    const props = harnessMeta.properties.acp.properties.profiles.items.properties;
    expect(props.fs.default,).toBe(true,);
    expect(props.bwrapPath.type,).toBe("string",);
  });

  it("json-schema meta documents tosGrayzoneAcknowledged with the ToS warning", () => {
    const prop = harnessMeta.properties.acp.properties.profiles.items.properties.tosGrayzoneAcknowledged;
    expect(prop.type,).toBe("boolean",);
    expect(prop.default,).toBe(false,);
    expect(prop.description,).toMatch(/may conflict with the provider's ToS/,);
  });

  it("jsonSchema includes the harness section", () => {
    const schema = jsonSchema();
    const props = schema.properties as Record<string, { properties?: Record<string, unknown> }>;
    expect(props.harness?.properties?.acp,).toBeDefined();
  });

  it("exports match the runtime tier/capability lists", () => {
    expect(harnessMeta.properties.acp,).toBeDefined();
    expect(HARNESS_DEFAULT_COOLDOWN_MS,).toBeGreaterThan(0,);
    expect(HARNESS_DEFAULT_MAX_CONSECUTIVE_FAILURES,).toBeGreaterThan(0,);
    // Validation error text is derived from these lists — keep them in sync.
    expect(() => validateAcpProfiles(acp([profile({ tiers: { bogus: { model: "a/b", capabilities: [], }, }, },),],),))
      .toThrow(/allowed: good, fast/,);
  });

  it("rejects a profile missing a name", () => {
    expect(() => validateAcpProfiles(acp([profile({ name: "", },),],),)).toThrow(/missing a name/,);
    expect(() => validateAcpProfiles(acp([profile({ name: undefined, },),],),)).toThrow(/missing a name/,);
  });

  it("rejects a profile with no tiers", () => {
    expect(() => validateAcpProfiles(acp([profile({ tiers: {}, },),],),)).toThrow(/at least one tier/,);
  });

  it("validates protocolVersion is 1 or 2", () => {
    expect(() => validateAcpProfiles(acp([profile({ protocolVersion: 1, },),],),)).not.toThrow();
    expect(() => validateAcpProfiles(acp([profile({ protocolVersion: 2, },),],),)).not.toThrow();
    for (const bad of [0, 3, 1.5,]) {
      expect(() => validateAcpProfiles(acp([profile({ protocolVersion: bad, },),],),)).toThrow(
        /protocolVersion must be 1 or 2/,
      );
    }
  });

  it("validates mode is a non-empty string", () => {
    expect(() => validateAcpProfiles(acp([profile({ mode: "plan", },),],),)).not.toThrow();
    for (const bad of ["", "   ", 1,]) {
      expect(() => validateAcpProfiles(acp([profile({ mode: bad, },),],),)).toThrow(/mode must be a non-empty string/,);
    }
  });

  it("validates mcpServers entries and args/env shapes", () => {
    const validServer = {
      name: "fs",
      command: "bun",
      args: ["--stdio",],
      env: [{ name: "TOKEN", value: "x", },],
    };

    expect(() => validateAcpProfiles(acp([profile({ mcpServers: [validServer,], },),],),)).not.toThrow();
    expect(() => validateAcpProfiles(acp([profile({ mcpServers: "fs", },),],),)).toThrow(
      /mcpServers must be an array/,
    );

    expect(() => validateAcpProfiles(acp([profile({ mcpServers: [{ command: "bun", },], },),],),)).toThrow(
      /missing a non-empty name/,
    );

    expect(() => validateAcpProfiles(acp([profile({ mcpServers: [{ name: "fs", },], },),],),)).toThrow(
      /missing a command/,
    );

    expect(() =>
      validateAcpProfiles(acp([profile({ mcpServers: [{ name: "fs", command: "bun", args: [1,], },], },),],),)
    )
      .toThrow(/args must be a string array/,);

    expect(() =>
      validateAcpProfiles(
        acp([profile({ mcpServers: [{ name: "fs", command: "bun", env: [{ name: "K", },], },], },),],),
      )
    )
      .toThrow(/env must be a \{name,value\} array/,);
  });

  it("validates additionalDirectories are absolute non-empty paths", () => {
    expect(() => validateAcpProfiles(acp([profile({ additionalDirectories: [process.cwd(),], },),],),)).not.toThrow();
    expect(() => validateAcpProfiles(acp([profile({ additionalDirectories: "/tmp", },),],),)).toThrow(
      /additionalDirectories must be an array/,
    );

    expect(() => validateAcpProfiles(acp([profile({ additionalDirectories: ["",], },),],),)).toThrow(
      /additionalDirectories must be non-empty paths/,
    );

    expect(() => validateAcpProfiles(acp([profile({ additionalDirectories: ["relative/dir",], },),],),)).toThrow(
      /additionalDirectories must be absolute/,
    );
  });
});

describe("harness auth modes (HARNESS_AUTH_MODES frozen contract)", () => {
  it("is exactly the shipped five-mode list, in order", () => {
    expect([...HARNESS_AUTH_MODES,],).toEqual(
      ["api-key", "byok", "local", "subscription", "subscription-signin",],
    );
  });

  it("accepts every listed mode through validateAcpProfiles", () => {
    for (const mode of HARNESS_AUTH_MODES) {
      expect(() => validateAcpProfiles(acp([profile({ authMode: mode, },),],),)).not.toThrow();
    }
  });

  it("accepts an absent authMode (undefined = unproven)", () => {
    expect(() => validateAcpProfiles(acp([profile({},),],),)).not.toThrow();
  });

  it("rejects an unlisted value with the exact derived error", () => {
    expect(() => validateAcpProfiles(acp([profile({ authMode: "bogus", },),],),)).toThrow(
      'harness.acp.profiles["p1"]: unknown authMode "bogus" (allowed: api-key, byok, local, subscription, subscription-signin)',
    );
  });

  it("is case-sensitive: other casings of listed modes are rejected", () => {
    expect(() => validateAcpProfiles(acp([profile({ authMode: "API-KEY", },),],),)).toThrow(
      /unknown authMode "API-KEY"/,
    );

    expect(() => validateAcpProfiles(acp([profile({ authMode: "Local", },),],),)).toThrow(/unknown authMode "Local"/,);
  });
});

describe("harness.transcripts config validation", () => {
  const base = () => structuredClone(HARNESS_DEFAULTS.transcripts,)!;

  it("accepts disabled default", () => {
    expect(() => validateHarnessTranscripts(undefined,)).not.toThrow();
    expect(() => validateHarnessTranscripts(base(),)).not.toThrow();
  });

  it("rejects unknown source kind", () => {
    const cfg = base();
    cfg.enabled = true;
    cfg.sources = [{ kind: "nope" as never, enabled: true, roots: [process.cwd(),], },];
    expect(() => validateHarnessTranscripts(cfg,)).toThrow(/unknown kind/,);
  });

  it("rejects relative and traversal roots", () => {
    const cfg = base();
    cfg.enabled = true;
    cfg.sources = [{ kind: "omp", enabled: true, roots: ["relative/path",], },];
    expect(() => validateHarnessTranscripts(cfg,)).toThrow(/must be absolute/,);
    cfg.sources = [{ kind: "omp", enabled: true, roots: ["/tmp/../x",], },];
    expect(() => validateHarnessTranscripts(cfg,)).toThrow(/\.\./,);
  });

  it("rejects out-of-bounds caps and non-strict redaction", () => {
    const cfg = base();
    cfg.enabled = true;
    cfg.maxBytes = 16 * 1024 * 1024 + 1;
    expect(() => validateHarnessTranscripts(cfg,)).toThrow(/maxBytes/,);
    cfg.maxBytes = 1024;
    cfg.maxTurns = 0;
    expect(() => validateHarnessTranscripts(cfg,)).toThrow(/maxTurns/,);
    cfg.maxTurns = 10;
    cfg.redaction = { mode: "strict", redactSecrets: false, redactAbsoluteHomePaths: true, };
    expect(() => validateHarnessTranscripts(cfg,)).toThrow(/redactSecrets/,);
  });

  it("accepts a valid enabled source", () => {
    const cfg = base();
    cfg.enabled = true;
    cfg.sources = [{ kind: "omp", enabled: true, roots: [process.cwd(),], },];
    expect(() => validateHarnessTranscripts(cfg,)).not.toThrow();
  });

  it("rejects a non-boolean enabled flag and invalid redaction", () => {
    const nonBool = base();
    (nonBool as { enabled?: unknown }).enabled = "yes";
    expect(() => validateHarnessTranscripts(nonBool,)).toThrow(/enabled must be a boolean/,);

    const missingRedaction = base();
    missingRedaction.enabled = true;
    (missingRedaction as { redaction?: unknown }).redaction = undefined;
    expect(() => validateHarnessTranscripts(missingRedaction,)).toThrow(/redaction is required/,);

    const badMode = base();
    badMode.enabled = true;
    (badMode.redaction as { mode?: unknown }).mode = "lenient";
    expect(() => validateHarnessTranscripts(badMode,)).toThrow(/mode must be "strict"/,);

    const homePaths = base();
    homePaths.enabled = true;
    homePaths.redaction.redactAbsoluteHomePaths = false;
    expect(() => validateHarnessTranscripts(homePaths,)).toThrow(/redactAbsoluteHomePaths must be true/,);
  });

  it("rejects malformed transcript sources", () => {
    const nonArray = base();
    nonArray.enabled = true;
    (nonArray as { sources?: unknown }).sources = "omp";
    expect(() => validateHarnessTranscripts(nonArray,)).toThrow(/sources must be an array/,);

    const notObject = base();
    notObject.enabled = true;
    notObject.sources = [null as never,];
    expect(() => validateHarnessTranscripts(notObject,)).toThrow(/entry must be an object/,);

    const dupKind = base();
    dupKind.enabled = true;
    dupKind.sources = [
      { kind: "omp", enabled: true, roots: [process.cwd(),], },
      { kind: "omp", enabled: true, roots: [process.cwd(),], },
    ];

    expect(() => validateHarnessTranscripts(dupKind,)).toThrow(/duplicate source kind "omp"/,);

    const badEnabled = base();
    badEnabled.enabled = true;
    badEnabled.sources = [{ kind: "omp", enabled: "yes" as never, roots: [process.cwd(),], },];
    expect(() => validateHarnessTranscripts(badEnabled,)).toThrow(/enabled must be a boolean/,);

    const badRoots = base();
    badRoots.enabled = true;
    badRoots.sources = [{ kind: "omp", enabled: true, roots: "x" as never, },];
    expect(() => validateHarnessTranscripts(badRoots,)).toThrow(/roots must be an array/,);
  });

  it("rejects malformed transcript roots and requires existing directories", () => {
    const emptyRoot = base();
    emptyRoot.enabled = true;
    emptyRoot.sources = [{ kind: "omp", enabled: true, roots: ["  ",], },];
    expect(() => validateHarnessTranscripts(emptyRoot,)).toThrow(/non-empty paths/,);

    const duplicateRoot = base();
    duplicateRoot.enabled = true;
    duplicateRoot.sources = [{ kind: "omp", enabled: true, roots: [process.cwd(), process.cwd(),], },];
    expect(() => validateHarnessTranscripts(duplicateRoot,)).toThrow(/duplicate root/,);

    const missingRoot = base();
    missingRoot.enabled = true;
    missingRoot.sources = [
      { kind: "omp", enabled: true, roots: [`${process.cwd()}/__missing_transcript_root__`,], },
    ];

    expect(() => validateHarnessTranscripts(missingRoot,)).toThrow(/does not exist/,);

    const fileRoot = base();
    fileRoot.enabled = true;
    fileRoot.sources = [{ kind: "omp", enabled: true, roots: [fileURLToPath(import.meta.url,),], },];
    expect(() => validateHarnessTranscripts(fileRoot,)).toThrow(/is not a directory/,);
  });
});
