// SPDX-License-Identifier: LGPL-3.0-or-later
import { describe, expect, test, } from "bun:test";
import {
  asError,
  asNumber,
  asRecord,
  assertNever,
  asString,
  clamp01,
  type FetchFailure,
  isRecord,
  safeFetch,
  safeFetchWithRetry,
  secureToken,
  sleep,
  toErrorMessage,
  uid,
} from "./utils.ts";

describe("utils.ts", () => {
  describe("uid", () => {
    test("generates UUID string", () => {
      const id = uid();
      expect(typeof id,).toBe("string",);
      expect(id.length,).toBe(36,);
      expect(id,).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,);
    });
  });

  describe("secureToken", () => {
    test("generates 32-char hex string", () => {
      const token = secureToken();
      expect(typeof token,).toBe("string",);
      expect(token.length,).toBe(32,);
      expect(token,).toMatch(/^[0-9a-f]{32}$/,);
    });
  });

  describe("asError", () => {
    test("returns Error instance for Error input", () => {
      const err = new Error("test error",);
      expect(asError(err,),).toBe(err,);
    });

    test("wraps string in Error for non-Error input", () => {
      const result = asError("string error",);
      expect(result,).toBeInstanceOf(Error,);
      expect(result.message,).toBe("string error",);
    });
  });

  describe("toErrorMessage", () => {
    test("extracts message from Error", () => {
      const err = new Error("my error",);
      expect(toErrorMessage(err,),).toBe("my error",);
    });

    test("returns 'Unknown error' for non-Error input", () => {
      expect(toErrorMessage("failure",),).toBe("Unknown error",);
      expect(toErrorMessage(123,),).toBe("Unknown error",);
    });
  });

  describe("assertNever", () => {
    test("throws with unhandled case message", () => {
      expect(() => assertNever({ __brand: "unknown", } as never,)).toThrow("Unhandled case",);
    });

    test("handles circular values without throwing a second error", () => {
      const circular: { self?: unknown } = {};
      circular.self = circular;
      expect(() => assertNever(circular as never,)).toThrow("Unhandled case: [object Object]",);
    });
  });
});

describe("record narrowing", () => {
  test("isRecord accepts only a non-null, non-array object", () => {
    expect(isRecord({ a: 1, },),).toBe(true,);
    expect(isRecord(null,),).toBe(false,);
    expect(isRecord([1, 2,],),).toBe(false,);
    expect(isRecord("str",),).toBe(false,);
    expect(isRecord(7,),).toBe(false,);
  });

  test("asRecord returns the object view, or undefined", () => {
    const value = { a: 1, };
    expect(asRecord(value,),).toBe(value,);
    expect(asRecord(null,),).toBeUndefined();
    expect(asRecord([1, 2,],),).toBeUndefined();
    expect(asRecord("str",),).toBeUndefined();
  });
});

describe("asString", () => {
  test("returns non-empty strings and undefined otherwise", () => {
    expect(asString("value",),).toBe("value",);
    expect(asString("",),).toBeUndefined();
    expect(asString(42,),).toBeUndefined();
    expect(asString(null,),).toBeUndefined();
  });
});

describe("asNumber", () => {
  test("returns finite numbers and undefined otherwise", () => {
    expect(asNumber(3,),).toBe(3,);
    expect(asNumber(0,),).toBe(0,);
    expect(asNumber(-1.5,),).toBe(-1.5,);
    expect(asNumber("3",),).toBeUndefined();
    expect(asNumber(Number.NaN,),).toBeUndefined();
    expect(asNumber(Number.POSITIVE_INFINITY,),).toBeUndefined();
    expect(asNumber(undefined,),).toBeUndefined();
  });
});

describe("clamp01", () => {
  test("clamps finite numbers into [0, 1]", () => {
    expect(clamp01(0.5,),).toBe(0.5,);
    expect(clamp01(0,),).toBe(0,);
    expect(clamp01(1,),).toBe(1,);
    expect(clamp01(2,),).toBe(1,);
    expect(clamp01(-1,),).toBe(0,);
  });

  test("returns 0 for non-numbers and non-finite values", () => {
    for (const value of [undefined, null, "0.5", Number.NaN, Number.POSITIVE_INFINITY,]) {
      expect(clamp01(value,),).toBe(0,);
    }
  });
});

describe("sleep", () => {
  test("resolves after the delay, not synchronously", async () => {
    let resolved = false;
    const pending = sleep(5,).then(() => {
      resolved = true;
    },);

    expect(resolved,).toBe(false,);
    await pending;
    expect(resolved,).toBe(true,);
  });
});

describe("safe-fetch barrel", () => {
  test("re-exports fetch helpers and failure type", () => {
    expect(typeof safeFetch,).toBe("function",);
    expect(typeof safeFetchWithRetry,).toBe("function",);
    const failure = { message: "denied", body: "denied", status: 403, } as FetchFailure;
    expect(failure.body,).toBe("denied",);
  });
});
