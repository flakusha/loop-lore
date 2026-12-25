// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { deriveTickRng, hashSeed, mulberry32, } from "./rng";

describe("hashSeed", () => {
  test("no parts returns the FNV-1a offset basis", () => {
    expect(hashSeed(),).toBe(0x811c9dc5,);
  });

  test("deterministic across calls and processes-independent", () => {
    expect(hashSeed("w1", 7,),).toBe(hashSeed("w1", 7,),);
  });

  test("result is an unsigned 32-bit integer", () => {
    const h = hashSeed("anything", 42,);
    expect(h,).toBeGreaterThanOrEqual(0,);
    expect(h,).toBeLessThanOrEqual(0xffffffff,);
    expect(Number.isInteger(h,),).toBe(true,);
  });

  test("separator prevents part-boundary collisions", () => {
    expect(hashSeed("ab", "c",),).not.toBe(hashSeed("a", "bc",),);
    expect(hashSeed("1", "2",),).not.toBe(hashSeed("12",),);
  });

  test("different parts hash differently; numbers use string form", () => {
    expect(hashSeed("a",),).not.toBe(hashSeed("b",),);
    expect(hashSeed(1,),).toBe(hashSeed("1",),);
  });
});

describe("mulberry32", () => {
  test("deterministic: same seed replays the same sequence", () => {
    const a = mulberry32(123,);
    const b = mulberry32(123,);
    for (let i = 0; i < 10; i++) {
      expect(a(),).toBe(b(),);
    }
  });

  test("different seeds give different sequences", () => {
    expect(mulberry32(1,)(),).not.toBe(mulberry32(2,)(),);
  });

  test("values lie in [0, 1)", () => {
    const rng = mulberry32(0xdeadbeef,);
    for (let i = 0; i < 1000; i++) {
      const v = rng();
      expect(v,).toBeGreaterThanOrEqual(0,);
      expect(v,).toBeLessThan(1,);
    }
  });

  test("state advances: successive draws differ", () => {
    const rng = mulberry32(9,);
    expect(rng(),).not.toBe(rng(),);
  });

  test("seed is treated as unsigned 32-bit", () => {
    expect(mulberry32(-1,)(),).toBe(mulberry32(0xffffffff,)(),);
  });
});

describe("deriveTickRng", () => {
  test("null seed returns Math.random itself", () => {
    expect(deriveTickRng({ seed: null, worldId: "w", tickIndex: 0, },),).toBe(Math.random,);
  });

  test("seeded path is deterministic per (seed, worldId, tickIndex)", () => {
    const mk = () => deriveTickRng({ seed: 5, worldId: "world-a", tickIndex: 3, },);
    expect(mk()(),).toBe(mk()(),);
    expect(mk()(),).toBe(mk()(),);
  });

  test("seeded stream matches mulberry32(hashSeed(seed, worldId, tickIndex))", () => {
    const derived = deriveTickRng({ seed: 77, worldId: "w2", tickIndex: 11, },);
    const direct = mulberry32(hashSeed(77, "w2", 11,),);
    expect(derived(),).toBe(direct(),);
    expect(derived(),).toBe(direct(),);
  });

  test("different tickIndex yields a different stream", () => {
    const t0 = deriveTickRng({ seed: 5, worldId: "w", tickIndex: 0, },);
    const t1 = deriveTickRng({ seed: 5, worldId: "w", tickIndex: 1, },);
    expect(t0(),).not.toBe(t1(),);
  });

  test("different worldId yields a different stream", () => {
    const w1 = deriveTickRng({ seed: 5, worldId: "w1", tickIndex: 0, },);
    const w2 = deriveTickRng({ seed: 5, worldId: "w2", tickIndex: 0, },);
    expect(w1(),).not.toBe(w2(),);
  });
});
