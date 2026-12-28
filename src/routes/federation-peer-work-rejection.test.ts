// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct tests for the peer-work rejection helpers extracted for the size
 * budget: envelope serialization, bearer parsing, and executor failure
 * classification.
 */
import { describe, expect, test, } from "bun:test";
import { PeerWorkErrorCode, } from "../federation/peer-work-wire";
import {
  classifyExecutorFailure,
  peerWorkRejectionResponse,
  readBearerCredential,
} from "./federation-peer-work-rejection";

describe("readBearerCredential", () => {
  test("extracts the token from a Bearer header", () => {
    expect(readBearerCredential("Bearer secret-token",),).toBe("secret-token",);
  });

  test("accepts a case-insensitive scheme and trims padding", () => {
    expect(readBearerCredential("  bearer abc123  ",),).toBe("abc123",);
  });

  test("returns null for a missing header", () => {
    expect(readBearerCredential(null,),).toBeNull();
  });

  test("returns null for malformed or non-Bearer headers", () => {
    expect(readBearerCredential("Basic abc123",),).toBeNull();
    expect(readBearerCredential("Bearer",),).toBeNull();
    expect(readBearerCredential("Bearer two words",),).toBeNull();
  });
});

describe("peerWorkRejectionResponse", () => {
  test("serializes the namespaced code in the error envelope", async () => {
    const res = peerWorkRejectionResponse({
      status: 429,
      errorCode: PeerWorkErrorCode.QuotaExceeded,
      message: "quota exhausted",
    },);

    expect(res.status,).toBe(429,);
    const body = (await res.json()) as {
      error: string;
      code: string;
      data: { error_code: string };
    };

    expect(body.error,).toBe("quota exhausted",);
    expect(body.code,).toBe("TOO_MANY_REQUESTS",);
    expect(body.data.error_code,).toBe(PeerWorkErrorCode.QuotaExceeded,);
  });

  test("maps an internal failure to SERVER_ERROR", async () => {
    const res = peerWorkRejectionResponse({
      status: 500,
      errorCode: PeerWorkErrorCode.Failed,
      message: "peer workload failed",
    },);

    expect(res.status,).toBe(500,);
    const body = (await res.json()) as { code: string };
    expect(body.code,).toBe("SERVER_ERROR",);
  });
});

describe("classifyExecutorFailure", () => {
  test("classifies an aborted signal as a 499 cancellation", () => {
    const abort = new AbortController();
    abort.abort();

    const rejection = classifyExecutorFailure(new Error("aborted",), abort.signal,);

    expect(rejection.status,).toBe(499,);
    expect(rejection.errorCode,).toBe(PeerWorkErrorCode.Cancelled,);
    expect(rejection.message,).toBe("peer workload cancelled before any output",);
  });

  test("classifies an AbortError as a cancellation even with a live signal", () => {
    const error = Object.assign(new Error("aborted",), { name: "AbortError", },);

    const rejection = classifyExecutorFailure(error, new AbortController().signal,);

    expect(rejection.status,).toBe(499,);
    expect(rejection.errorCode,).toBe(PeerWorkErrorCode.Cancelled,);
  });

  test("classifies any other failure as a 500 without echoing the cause", () => {
    const rejection = classifyExecutorFailure(
      new Error("provider exploded",),
      new AbortController().signal,
    );

    expect(rejection.status,).toBe(500,);
    expect(rejection.errorCode,).toBe(PeerWorkErrorCode.Failed,);
    expect(rejection.message,).toBe("peer workload failed",);
    expect(rejection.message,).not.toContain("provider exploded",);
  });
});
