// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Mapping + envelope-shape tests for the canonical error handler. */

import { Value, } from "@sinclair/typebox/value";
import { describe, expect, test, } from "bun:test";
import { SmkMissingError, } from "../crypto/smk";
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  StaleChatKeyError,
} from "../routes/http-utils/status";
import { ErrorEnvelope, } from "../validation/error-envelope";
import { errorHandler, } from "./error-handler";

describe("errorHandler", () => {
  test("maps NotFoundError to 404 NOT_FOUND", async () => {
    const res = errorHandler(new NotFoundError("World", "w-1",), "req-1",);
    expect(res.status,).toBe(404,);
    const body = await res.json();
    expect(body.error_code,).toBe("NOT_FOUND",);
    expect(body.request_id,).toBe("req-1",);
    expect(Value.Check(ErrorEnvelope, body,),).toBe(true,);
  });

  test("maps ForbiddenError to 403 FORBIDDEN", async () => {
    const res = errorHandler(new ForbiddenError(), "req-2",);
    expect(res.status,).toBe(403,);
    const body = await res.json();
    expect(body.error_code,).toBe("FORBIDDEN",);
    expect(Value.Check(ErrorEnvelope, body,),).toBe(true,);
  });

  test("wraps unknown errors as 500 SERVER_ERROR with envelope shape", async () => {
    for (const err of [new Error("boom",), "string failure", undefined,]) {
      const res = errorHandler(err, "req-3",);
      expect(res.status,).toBe(500,);
      const body = await res.json();
      expect(body.error_code,).toBe("SERVER_ERROR",);
      expect(body.request_id,).toBe("req-3",);
      expect(Value.Check(ErrorEnvelope, body,),).toBe(true,);
    }
  });

  test("never leaks an unknown error message to the client", async () => {
    const res = errorHandler(new Error("db password rejected at 10.0.0.5",), "req-4",);
    const body = await res.json();

    expect(body.message,).toBe("Internal server error",);
    expect(JSON.stringify(body,),).not.toContain("password",);
  });

  test("maps BadRequestError to 400 and keeps its client-safe message", async () => {
    const res = errorHandler(new BadRequestError("name is required",), "req-5",);
    const body = await res.json();

    expect(res.status,).toBe(400,);
    expect(body.error_code,).toBe("BAD_REQUEST",);
    expect(body.message,).toBe("name is required",);
  });

  test("maps StaleChatKeyError to recoverable 409 STALE_CHAT_KEY", async () => {
    const res = errorHandler(new StaleChatKeyError(), "req-6",);
    const body = await res.json();

    expect(res.status,).toBe(409,);
    expect(body.error_code,).toBe("STALE_CHAT_KEY",);
  });

  test("maps SmkMissingError to 503 SERVICE_UNAVAILABLE naming the key", async () => {
    const res = errorHandler(new SmkMissingError(), "req-7",);
    const body = await res.json();

    expect(res.status,).toBe(503,);
    expect(body.error_code,).toBe("SERVICE_UNAVAILABLE",);
    expect(body.message,).toContain("SERVER_ENCRYPTION_KEY",);
    expect(Value.Check(ErrorEnvelope, body,),).toBe(true,);
  });
});
