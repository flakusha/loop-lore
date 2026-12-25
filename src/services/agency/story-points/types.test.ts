// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import {
  assertValidAmount,
  CapExceededError,
  InsufficientStoryPointsError,
  InvalidAmountError,
} from "./types";

describe("assertValidAmount", () => {
  test("non-positive amounts throw InvalidAmountError carrying the amount", () => {
    for (const amount of [0, -1, -250,]) {
      expect(() => assertValidAmount(amount,)).toThrow(InvalidAmountError,);
      try {
        assertValidAmount(amount,);
        throw new Error("assertValidAmount should have thrown",);
      } catch (err) {
        expect(err,).toBeInstanceOf(InvalidAmountError,);
        expect((err as InvalidAmountError).amount,).toBe(amount,);
        expect((err as Error).name,).toBe("InvalidAmountError",);
        expect((err as Error).message,).toContain(String(amount,),);
      }
    }
  });

  test("fractional and non-finite amounts are rejected", () => {
    expect(() => assertValidAmount(2.5,)).toThrow(InvalidAmountError,);
    expect(() => assertValidAmount(Number.NaN,)).toThrow(InvalidAmountError,);
    expect(() => assertValidAmount(Number.POSITIVE_INFINITY,)).toThrow(InvalidAmountError,);
  });
});

describe("story-points error contracts", () => {
  test("InsufficientStoryPointsError exposes actor, requested and available", () => {
    const err = new InsufficientStoryPointsError("actor-1", 50, 20,);
    expect(err.name,).toBe("InsufficientStoryPointsError",);
    expect(err.actorId,).toBe("actor-1",);
    expect(err.requested,).toBe(50,);
    expect(err.available,).toBe(20,);
    expect(err.message,).toContain("actor-1",);
    expect(err.message,).toContain("50",);
    expect(err.message,).toContain("20",);
    expect(err,).toBeInstanceOf(Error,);
  });

  test("CapExceededError exposes actor, attempted and cap", () => {
    const err = new CapExceededError("actor-2", 130, 100,);
    expect(err.name,).toBe("CapExceededError",);
    expect(err.actorId,).toBe("actor-2",);
    expect(err.attempted,).toBe(130,);
    expect(err.cap,).toBe(100,);
    expect(err.message,).toContain("+130",);
  });
});
