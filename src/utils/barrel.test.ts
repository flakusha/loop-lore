// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  asError,
  asNumber,
  assertNever,
  asString,
  clamp01,
  sleep,
  toErrorMessage,
} from "../utils";

describe("utils barrel", () => {
  describe("clamp01", () => {
    test("keeps finite values inside [0, 1]", () => {
      expect(clamp01(0.5,),).toBe(0.5,);
      expect(clamp01(0,),).toBe(0,);
      expect(clamp01(1,),).toBe(1,);
    });

    test("clamps values outside [0, 1]", () => {
      expect(clamp01(2,),).toBe(1,);
      expect(clamp01(-1,),).toBe(0,);
    });

    test("returns 0 for non-finite and non-number inputs", () => {
      for (const value of [Number.NaN, Number.POSITIVE_INFINITY, undefined, "0.5",]) {
        expect(clamp01(value,),).toBe(0,);
      }
    });
  });

  describe("assertNever", () => {
    test("throws with the JSON rendering of the value", () => {
      expect(() => assertNever({ kind: "nope", } as never,)).toThrow('Unhandled case: {"kind":"nope"}',);
    });

    test("survives circular values through the string fallback", () => {
      const circular: { self?: unknown } = {};
      circular.self = circular;
      expect(() => assertNever(circular as never,)).toThrow("Unhandled case: [object Object]",);
    });
  });

  describe("asNumber", () => {
    test("passes finite numbers", () => {
      expect(asNumber(3,),).toBe(3,);
      expect(asNumber(0,),).toBe(0,);
      expect(asNumber(-1.5,),).toBe(-1.5,);
    });

    test("rejects non-numbers and non-finite values", () => {
      for (const value of ["3", Number.NaN, Number.POSITIVE_INFINITY, undefined,]) {
        expect(asNumber(value,),).toBeUndefined();
      }
    });
  });

  describe("asString", () => {
    test("passes non-empty strings", () => {
      expect(asString("ok",),).toBe("ok",);
    });

    test("rejects empty and non-string values", () => {
      for (const value of ["", 42, null,]) {
        expect(asString(value,),).toBeUndefined();
      }
    });
  });

  describe("asError and toErrorMessage", () => {
    test("keeps an Error instance", () => {
      const error = new Error("boom",);
      expect(asError(error,),).toBe(error,);
      expect(toErrorMessage(error,),).toBe("boom",);
    });

    test("coerces non-Error input", () => {
      expect(asError("boom",),).toBeInstanceOf(Error,);
      expect(asError("boom",).message,).toBe("boom",);
      expect(toErrorMessage(42,),).toBe("Unknown error",);
    });
  });

  describe("sleep", () => {
    test("resolves after the delay", async () => {
      await sleep(1,);
    });
  });
});
