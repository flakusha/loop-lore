// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * In-process registry tests: every test builds its own registry with an
 * injected factory, disposer, clock and canonicalizer. No process spawns,
 * sockets, timers or shared globals.
 */
import { describe, expect, it, } from "bun:test";
import {
  type AcquireParams,
  createInstanceRegistry,
  type InstanceKey,
  type InstanceLease,
  type InstanceRegistry,
} from "./instance-registry";

interface Harness {
  label: string;
}

interface FixtureOptions {
  maxInstances?: number;
  idleTtlMs?: number;
  /** Omit the injected TTL so the registry default applies. */
  useDefaultTtl?: boolean;
  canonicalize?: (root: string,) => string;
  failCanonicalize?: boolean;
}

function fixture(options: FixtureOptions = {},) {
  let clock = 1_000;
  const created: InstanceKey[] = [];
  const disposed: InstanceKey[] = [];
  const registry = createInstanceRegistry<Harness>({
    create: (key: InstanceKey,): Harness => {
      created.push(key,);
      return { label: `instance-${created.length}`, };
    },
    dispose: (_instance: Harness, key: InstanceKey,): void => {
      disposed.push(key,);
    },
    now: (): number => clock,
    maxInstances: options.maxInstances,
    idleTtlMs: options.useDefaultTtl === true ? undefined : options.idleTtlMs ?? 50,
    canonicalize: options.failCanonicalize === true
      ? (): string => {
        throw new Error("realpath failed",);
      }
      : options.canonicalize ?? ((root: string,): string => root),
  },);

  return {
    registry,
    created,
    disposed,
    advance: (ms: number,): void => {
      clock += ms;
    },
  };
}

function params(overrides: Partial<AcquireParams> = {},): AcquireParams {
  return {
    root: "/repo",
    head: "head-a",
    toolchain: "tsgo-5.9",
    principal: "user:u1",
    ...overrides,
  };
}

/**
 * Acquire and unwrap, so a refusal fails the test rather than a type guard.
 * @throws {Error} when the registry refuses the acquire
 */
async function leaseOf(
  registry: InstanceRegistry<Harness>,
  input: AcquireParams,
): Promise<InstanceLease<Harness>> {
  const result = await registry.acquire(input,);
  if (!result.ok) { throw new Error(result.error.message,); }
  return result.lease;
}

describe("instance registry", () => {
  it("shares one spawned instance for the same key", async () => {
    const f = fixture();
    const first = await leaseOf(f.registry, params(),);
    const second = await leaseOf(f.registry, params(),);

    expect(second.instance,).toBe(first.instance,);
    expect(f.created,).toHaveLength(1,);
    expect(f.registry.liveCount,).toBe(1,);

    first.dispose();
    second.dispose();
    expect(f.registry.liveCount,).toBe(1,);
    f.advance(50,);
    expect(await f.registry.sweep(),).toBe(1,);
    expect(f.disposed,).toHaveLength(1,);
  });

  it("canonicalizes alias roots onto one key", async () => {
    const f = fixture({
      canonicalize: (root: string,): string => root === "/alias" ? "/repo" : root,
    },);

    const direct = await leaseOf(f.registry, params(),);
    const alias = await leaseOf(f.registry, params({ root: "/alias", },),);

    expect(alias.instance,).toBe(direct.instance,);
    expect(alias.key.canonicalRoot,).toBe("/repo",);
    expect(f.created,).toHaveLength(1,);
  });

  it("separates instances across root, HEAD, toolchain and principal", async () => {
    const f = fixture({ maxInstances: 5, },);
    const base = await leaseOf(f.registry, params(),);
    const variants = [
      params({ root: "/other", },),
      params({ head: "head-b", },),
      params({ toolchain: "serena", },),
      params({ principal: "user:u2", },),
    ];

    const leases = [];
    for (const input of variants) {
      leases.push(await leaseOf(f.registry, input,),);
    }

    expect(new Set([base, ...leases,].map((lease,) => lease.instance),).size,).toBe(5,);
    expect(f.created,).toHaveLength(5,);
    const again = await leaseOf(f.registry, params(),);
    expect(again.instance,).toBe(base.instance,);
    expect(f.created,).toHaveLength(5,);
  });

  it("creates a fresh handle when HEAD changes", async () => {
    const f = fixture();
    const before = await leaseOf(f.registry, params(),);
    before.dispose();

    const after = await leaseOf(f.registry, params({ head: "head-b", },),);

    expect(after.instance,).not.toBe(before.instance,);
    expect(after.key.head,).toBe("head-b",);
    expect(before.key.head,).toBe("head-a",);
    expect(f.created,).toHaveLength(2,);
  });

  it("refuses at capacity before calling the spawn factory", async () => {
    const f = fixture({ maxInstances: 2, },);
    const held = await leaseOf(f.registry, params(),);
    await leaseOf(f.registry, params({ principal: "user:u2", },),);

    const refused = await f.registry.acquire(params({ principal: "user:u3", },),);

    expect(refused.ok,).toBe(false,);
    if (!refused.ok) {
      expect(refused.error.code,).toBe("capacity",);
    }

    expect(f.created,).toHaveLength(2,);
    expect(f.registry.liveCount,).toBe(2,);
    expect((await leaseOf(f.registry, params(),)).instance,).toBe(held.instance,);
    expect(f.created,).toHaveLength(2,);
  });

  it("makes dispose idempotent and evicts idle entries once", async () => {
    const f = fixture();
    const lease = await leaseOf(f.registry, params(),);
    lease.dispose();
    lease.dispose();
    lease.dispose();

    f.advance(49,);
    expect(await f.registry.sweep(),).toBe(0,);
    f.advance(1,);
    expect(await f.registry.sweep(),).toBe(1,);
    expect(await f.registry.sweep(),).toBe(0,);
    expect(f.disposed,).toHaveLength(1,);
    expect(f.registry.liveCount,).toBe(0,);
    expect((await leaseOf(f.registry, params(),)).instance,).not.toBe(lease.instance,);
    expect(f.created,).toHaveLength(2,);
  });

  it("outlasts slow local inference with the 10-minute default TTL", async () => {
    const f = fixture({ useDefaultTtl: true, },);
    const lease = await leaseOf(f.registry, params(),);

    // A held lease never starts the idle clock, even across a slow turn.
    f.advance(61_000,);
    expect(await f.registry.sweep(),).toBe(0,);
    expect(f.created,).toHaveLength(1,);

    lease.dispose();
    f.advance(61_000,);
    expect(await f.registry.sweep(),).toBe(0,);
    expect(f.created,).toHaveLength(1,);

    // Idle since t=62_000; now past 600_000 ms idle (662_000 ms total).
    f.advance(540_000,);
    expect(await f.registry.sweep(),).toBe(1,);
    expect((await leaseOf(f.registry, params(),)).instance,).not.toBe(lease.instance,);
    expect(f.created,).toHaveLength(2,);
  });

  it("returns a typed error without spawning when the root cannot be canonicalized", async () => {
    const f = fixture({ failCanonicalize: true, },);

    const result = await f.registry.acquire(params(),);

    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.error.code,).toBe("invalid_root",);
    }

    expect(f.created,).toHaveLength(0,);
  });

  it("carries no unsaved-buffer state on the lease", async () => {
    const f = fixture();
    const lease = await leaseOf(f.registry, params(),);

    expect(Object.keys(lease,).sort(),).toEqual(["dispose", "instance", "key",],);
    expect(Object.values(lease,).some((value,) => value instanceof Map),).toBe(false,);
    expect("documents" in lease,).toBe(false,);
  });
});
