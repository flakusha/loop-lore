// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ProfileRegistry probe tests: advertised-model validation (drift degrades
 * the tier), probe failure marks unhealthy, probes are memoized. Pure
 * in-memory fakes — parallel-safe.
 */
import { describe, expect, it, } from "bun:test";
import { mkdtempSync, rmSync, } from "node:fs";
import { join, } from "node:path";
import type { AcpProfileConfig, } from "../../config/schema/harness";
import { appTmpRoot, } from "../../test-utils/tmp-root";
import { type HarnessAdapterFactory, } from "./adapter-types";
import { fakeFactory, } from "./fakes";
import { ProfileRegistry, } from "./profile-registry";

/** A profile config with both tiers. */
function cfg(name: string, good: string, fast: string,): AcpProfileConfig {
  return {
    name,
    command: ["fake", name,],
    tiers: {
      good: { model: good, capabilities: ["tools", "thinking",], },
      fast: { model: fast, capabilities: ["tools",], },
    },
  };
}

/** Registry over the given specs. */
function registry(
  acp: { enabled: boolean; profiles: AcpProfileConfig[] },
  specs: Parameters<typeof fakeFactory>[0],
): ProfileRegistry {
  const { factory, } = fakeFactory(specs,);
  return new ProfileRegistry({ acp, factory, },);
}

describe("ProfileRegistry", () => {
  it("probes lazily and keeps advertised tiers healthy", async () => {
    const reg = registry(
      { enabled: true, profiles: [cfg("p", "zai/glm", "zai/flash",),], },
      { p: { models: ["zai/glm", "zai/flash",], }, },
    );

    const probe = await reg.ensureProbed("p",);
    expect(probe.state,).toBe("healthy",);
    expect(probe.tiers,).toEqual([
      { tier: "good", model: "zai/glm", advertised: true, },
      { tier: "fast", model: "zai/flash", advertised: true, },
    ],);

    expect(reg.connection("p",),).toBeDefined();
  });

  it("degrades a tier whose model is not advertised (never throws)", async () => {
    const reg = registry(
      { enabled: true, profiles: [cfg("p", "zai/glm", "zai/gone",),], },
      { p: { models: ["zai/glm",], }, },
    );

    const probe = await reg.ensureProbed("p",);
    expect(probe.state,).toBe("healthy",);
    const fast = probe.tiers.find((t,) => t.tier === "fast");
    expect(fast?.advertised,).toBe(false,);
  });

  it("marks a profile unhealthy on spawn failure", async () => {
    const reg = registry(
      { enabled: true, profiles: [cfg("p", "zai/glm", "zai/flash",),], },
      { p: { models: [], failProbe: true, }, },
    );

    const probe = await reg.ensureProbed("p",);
    expect(probe.state,).toBe("unhealthy",);
    expect(probe.error,).toContain("spawn boom",);
    expect(reg.connection("p",),).toBeUndefined();
  });

  it("memoizes probes: second call returns the cached result", async () => {
    const reg = registry(
      { enabled: true, profiles: [cfg("p", "zai/glm", "zai/flash",),], },
      { p: { models: ["zai/glm", "zai/flash",], }, },
    );

    const first = await reg.ensureProbed("p",);
    const second = await reg.ensureProbed("p",);
    expect(second,).toBe(first,);
  });

  it("concurrent probes share one in-flight promise", async () => {
    const reg = registry(
      { enabled: true, profiles: [cfg("p", "zai/glm", "zai/flash",),], },
      { p: { models: ["zai/glm", "zai/flash",], }, },
    );

    const [a, b,] = await Promise.all([reg.ensureProbed("p",), reg.ensureProbed("p",),],);
    expect(b,).toBe(a,);
  });

  it("healthThresholds falls back to defaults", () => {
    const reg = registry(
      { enabled: true, profiles: [cfg("p", "zai/glm", "zai/flash",),], },
      { p: { models: [], }, },
    );

    expect(reg.healthThresholds("p",),).toEqual({ maxConsecutiveFailures: 3, cooldownMs: 300_000, },);
  });

  it("healthThresholds reads profile overrides", () => {
    const profile = cfg("p", "a/b", "a/c",);
    profile.health = { maxConsecutiveFailures: 5, cooldownMs: 1_000, };
    const reg = registry({ enabled: true, profiles: [profile,], }, { p: { models: [], }, },);
    expect(reg.healthThresholds("p",),).toEqual({ maxConsecutiveFailures: 5, cooldownMs: 1_000, },);
  });
});

describe("ProfileRegistry.closeAll", () => {
  it("closes every probed connection and drops them", async () => {
    const { factory, logs, } = fakeFactory({ p1: { models: [], }, p2: { models: [], }, },);
    const reg = new ProfileRegistry({
      acp: { enabled: true, profiles: [cfg("p1", "a/b", "a/c",), cfg("p2", "a/b", "a/c",),], },
      factory,
    },);

    await reg.ensureProbed("p1",);
    await reg.ensureProbed("p2",);
    reg.closeAll();

    expect(logs.get("p1",)?.closes,).toBe(1,);
    expect(logs.get("p2",)?.closes,).toBe(1,);
    expect(reg.connection("p1",),).toBeUndefined();
    expect(reg.connection("p2",),).toBeUndefined();
  });

  it("is a safe no-op with no connections, and idempotent", async () => {
    const { factory, logs, } = fakeFactory({ p: { models: [], }, },);
    const reg = new ProfileRegistry({
      acp: { enabled: true, profiles: [cfg("p", "a/b", "a/c",),], },
      factory,
    },);

    expect(() => reg.closeAll()).not.toThrow();

    await reg.ensureProbed("p",);
    reg.closeAll();
    // Second close proves idempotency (already cleared: a no-op), kept on its
    // own lines — do not rejoin into adjacent duplicates (weave-damage gate).
    reg.closeAll();

    expect(logs.get("p",)?.closes,).toBe(1,);
  });

  it("a throwing close never blocks the remaining ones", async () => {
    const { factory, logs, } = fakeFactory({ ok: { models: [], }, },);
    const throwing = {
      ...(await factory("ok", ["fake", "ok",],)),
      close: () => {
        throw new Error("close boom",);
      },
    };

    const reg = new ProfileRegistry({
      acp: { enabled: true, profiles: [cfg("bad", "a/b", "a/c",), cfg("ok", "a/b", "a/c",),], },
      factory: (profile, command, opts,) => (profile === "bad" ? throwing : factory(profile, command, opts,)),
    },);

    await reg.ensureProbed("bad",);
    await reg.ensureProbed("ok",);
    expect(() => reg.closeAll()).not.toThrow();

    expect(logs.get("ok",)?.closes,).toBe(1,);
    expect(reg.connection("bad",),).toBeUndefined();
    expect(reg.connection("ok",),).toBeUndefined();
  });
});

describe("ProfileRegistry (profile, root) keying", () => {
  it("opens one connection per root and keeps connection(profile) on the default root", async () => {
    const first = mkdtempSync(join(appTmpRoot("harness",), "registry-root-a-",),);
    const second = mkdtempSync(join(appTmpRoot("harness",), "registry-root-b-",),);
    try {
      const { factory, } = fakeFactory({ p: { models: ["m",], }, },);
      const roots: Array<string | undefined> = [];
      const tracking: HarnessAdapterFactory = (profile, command, options,) => {
        roots.push(options?.cwd,);
        return factory(profile, command, options,);
      };

      const reg = new ProfileRegistry({
        acp: { enabled: true, profiles: [cfg("p", "m", "m",),], },
        factory: tracking,
      },);

      const probeA = await reg.ensureProbed("p", first,);
      const probeB = await reg.ensureProbed("p", second,);
      expect(probeB,).not.toBe(probeA,);
      const connectionA = reg.connection("p", first,);
      const connectionB = reg.connection("p", second,);
      expect(connectionA,).toBeDefined();
      expect(connectionB,).toBeDefined();
      expect(connectionA,).not.toBe(connectionB,);
      expect(reg.connection("p",),).toBeUndefined();
      expect(roots,).toEqual([first, second,],);
      reg.closeAll();
    } finally {
      rmSync(first, { recursive: true, force: true, },);
      rmSync(second, { recursive: true, force: true, },);
    }
  });
});
