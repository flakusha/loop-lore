// SPDX-License-Identifier: LGPL-3.0-or-later

/**
 * Record narrowing in the ACP base: the array-excluding variant used by the
 * bridges that must never treat a JSON array as a params object.
 *
 * Resource contract: pure — no child process, no database, no ports, no
 * module state.
 */
import { describe, expect, it, } from "bun:test";
import { ACP_AUTH_REQUIRED_REASON, } from "./acp-auth-required";
import {
  asRecord,
  asRecordNonArray,
  boundedBytes,
  boundedData,
  isElicitationParams,
  MAX_DATA_CHARS,
  toAcpError,
} from "./acp-base";
import { HarnessAcpError, } from "./adapter-types";
import { JsonRpcRequestError, } from "./jsonrpc-process";

describe("asRecordNonArray", () => {
  it("returns null for an array", () => {
    expect(asRecordNonArray([1, 2,],),).toBeNull();
  });

  it("returns null for null and for primitives", () => {
    expect(asRecordNonArray(null,),).toBeNull();
    expect(asRecordNonArray("str",),).toBeNull();
  });

  it("returns the record itself for a plain object", () => {
    const value = { id: 1, };
    expect(asRecordNonArray(value,),).toBe(value,);
  });
});

describe("asRecord", () => {
  it("returns the value for objects, including arrays", () => {
    const value = { id: 1, };
    expect(asRecord(value,),).toBe(value,);
    const list = [1, 2,];
    expect(asRecord(list,),).toBe(list as unknown as Record<string, unknown> | null,);
  });

  it("returns null for null, undefined, and primitives", () => {
    expect(asRecord(null,),).toBeNull();
    expect(asRecord(undefined,),).toBeNull();
    expect(asRecord("str",),).toBeNull();
    expect(asRecord(7,),).toBeNull();
  });
});

describe("boundedBytes", () => {
  it("accepts strings within the UTF-8 byte limit, including empty strings", () => {
    expect(boundedBytes("hello", 5,),).toBe("hello",);
    expect(boundedBytes("", 0,),).toBe("",);
  });

  it("counts UTF-8 bytes rather than UTF-16 code units", () => {
    expect(boundedBytes("é", 1,),).toBeNull();
    expect(boundedBytes("é", 2,),).toBe("é",);
  });

  it("rejects over-limit and non-string values", () => {
    expect(boundedBytes("hello!", 5,),).toBeNull();
    expect(boundedBytes(42, 10,),).toBeNull();
    expect(boundedBytes(null, 10,),).toBeNull();
  });
});

describe("boundedData", () => {
  it("accepts valid base64 and rejects empty or malformed strings", () => {
    expect(boundedData("aGVsbG8=",),).toBe("aGVsbG8=",);
    expect(boundedData("",),).toBeNull();
    expect(boundedData("not base64!",),).toBeNull();
  });

  it("enforces the data length ceiling at the boundary", () => {
    const atLimit = "A".repeat(MAX_DATA_CHARS,);
    expect(boundedData(atLimit,),).toBe(atLimit,);
    expect(boundedData("A".repeat(MAX_DATA_CHARS + 1,),),).toBeNull();
  });

  it("rejects non-string values", () => {
    expect(boundedData(123,),).toBeNull();
    expect(boundedData(null,),).toBeNull();
  });
});

describe("isElicitationParams", () => {
  it("is true only when params carry a string mode", () => {
    expect(isElicitationParams({ mode: "form", },),).toBe(true,);
    expect(isElicitationParams({ mode: 1, },),).toBe(false,);
    expect(isElicitationParams({},),).toBe(false,);
    expect(isElicitationParams(null,),).toBe(false,);
    expect(isElicitationParams(undefined,),).toBe(false,);
    expect(isElicitationParams("mode",),).toBe(false,);
  });
});

describe("toAcpError", () => {
  it("maps auth-marker failures to auth_required without echoing wire text", () => {
    const result = toAcpError("prompt", new Error("auth_required token=super-secret",),);
    expect(result.kind,).toBe("auth_required",);
    expect(result.message,).toBe(ACP_AUTH_REQUIRED_REASON,);
    expect(result.message,).not.toContain("super-secret",);
  });

  it("detects auth markers on JsonRpcRequestError too", () => {
    const result = toAcpError("session", new JsonRpcRequestError("not authenticated", -32000,),);
    expect(result.kind,).toBe("auth_required",);
    expect(result.message,).toBe(ACP_AUTH_REQUIRED_REASON,);
  });

  it("returns an existing HarnessAcpError unchanged when it is not an auth failure", () => {
    const original = new HarnessAcpError("prompt", "boom",);
    expect(toAcpError("spawn", original,),).toBe(original,);
  });

  it("wraps a JsonRpcRequestError with the requested kind and cause", () => {
    const rpc = new JsonRpcRequestError("rpc failed", -32000,);
    const result = toAcpError("model", rpc,);
    expect(result,).toBeInstanceOf(HarnessAcpError,);
    expect(result,).not.toBe(rpc,);
    expect(result.kind,).toBe("model",);
    expect(result.message,).toBe("rpc failed",);
    expect(result.cause,).toBe(rpc,);
  });

  it("wraps plain errors and non-error throws with a message", () => {
    const err = new Error("boom",);
    const wrapped = toAcpError("spawn", err,);
    expect(wrapped.kind,).toBe("spawn",);
    expect(wrapped.message,).toBe("boom",);
    expect(wrapped.cause,).toBe(err,);

    const fromValue = toAcpError("session", "oops",);
    expect(fromValue.kind,).toBe("session",);
    expect(fromValue.message,).toBe("oops",);
    expect(fromValue.cause,).toBe("oops",);
  });
});
