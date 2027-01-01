// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for routes/http-utils/errors.ts#internalErrorResponse.
 *
 * The 500 envelope is what every handler's catch block returns, so the shape
 * is contract: a distinct SERVER_ERROR code (not the 400 a client error would
 * carry), the message passed through verbatim, and `data` present only when
 * the caller supplied it.
 */
import { describe, expect, test, } from "bun:test";
import type { Logger, } from "../../logger";
import {
  API_META,
  API_VERSION,
  badRequestResponse,
  conflictResponse,
  emotionJobNotFoundResponse,
  forbiddenResponse,
  internalError,
  internalErrorResponse,
  jsonError,
  notFoundResponse,
  notOwnerResponse,
  requireAuth,
  requireUserId,
  unauthorizedResponse,
} from "./errors";
import { HttpStatus, } from "./status";

/** Body shape every error helper produces. */
interface ErrorBody {
  error: string;
  code: string;
  meta: { api_version: string };
  data?: Record<string, unknown>;
}

describe("internalErrorResponse", () => {
  test("is a 500 carrying SERVER_ERROR, not a client-error code", async () => {
    const res = internalErrorResponse("Generation failed",);

    expect(res.status,).toBe(500,);
    const body = await res.json() as ErrorBody;
    expect(body.code,).toBe("SERVER_ERROR",);
    // A 500 that reported BAD_REQUEST would be indistinguishable from a
    // client mistake in the FE error handling.
    expect(body.code,).not.toBe("BAD_REQUEST",);
  });

  test("passes the message through verbatim as `error`", async () => {
    const message = "Question generation failed for chat abc";
    const body = await internalErrorResponse(message,).json() as ErrorBody;

    expect(body.error,).toBe(message,);
  });

  test("stamps the current api version in meta", async () => {
    const body = await internalErrorResponse("boom",).json() as ErrorBody;

    expect(body.meta.api_version,).toBe("1",);
  });

  test("omits `data` entirely when the caller passes none", async () => {
    const res = internalErrorResponse("boom",);
    const body = await res.json() as ErrorBody;

    expect(Object.hasOwn(body, "data",),).toBe(false,);
  });

  test("carries the caller's `data` payload when supplied", async () => {
    const body = await internalErrorResponse("boom", { chatId: "chat-7", step: "persist", },)
      .json() as ErrorBody;

    expect(body.data,).toEqual({ chatId: "chat-7", step: "persist", },);
  });

  test("an empty data object still counts as supplied", async () => {
    const body = await internalErrorResponse("boom", {},).json() as ErrorBody;

    // jsonError spreads `data` only when truthy — {} is truthy, so the key is
    // present; this pins the choice rather than leaving it incidental.
    expect(Object.hasOwn(body, "data",),).toBe(true,);
  });
});

describe("internalError", () => {
  /** Minimal spy: records logger.error calls, nothing else. */
  function spyLogger(calls: unknown[][],) {
    return {
      error: (...args: unknown[]) => {
        calls.push(args,);
      },
    } as unknown as Logger;
  }

  test("answers a generic 500 that never leaks the operation", async () => {
    const calls: unknown[][] = [];
    const res = internalError(spyLogger(calls,), "Failed to list keys", new Error("db down",),);

    expect(res.status,).toBe(500,);
    const body = await res.json() as ErrorBody;
    // The wire body is the fixed envelope, not the log-only operation.
    expect(body.error,).toBe("Internal server error",);
    expect(body.code,).toBe("SERVER_ERROR",);
  });

  test("logs the operation with the caught Error attached", () => {
    const calls: unknown[][] = [];
    const cause = new Error("db down",);

    internalError(spyLogger(calls,), "Failed to list keys", cause,);

    expect(calls,).toHaveLength(1,);
    expect(calls[0]![0],).toBe("Failed to list keys",);
    expect(calls[0]![1],).toBe(cause,);
  });

  test("a non-Error throw still logs (without a cause) and 500s", async () => {
    const calls: unknown[][] = [];

    const res = internalError(spyLogger(calls,), "Failed to list keys", "string blowup",);

    // error instanceof Error is false, so no cause is attached — must not throw.
    expect(calls[0]![1],).toBeUndefined();
    expect(res.status,).toBe(500,);
  });
});

describe("jsonError status-code invariant", () => {
  test("every 4xx/5xx HttpStatus member maps to a defined code with api_version meta", async () => {
    const errorStatuses = Object.values(HttpStatus,).filter((s,) => s >= 400);
    expect(errorStatuses.length,).toBeGreaterThan(0,);
    for (const status of errorStatuses) {
      const body = await jsonError({ message: "boom", status, },).json() as ErrorBody;
      expect(typeof body.code,).toBe("string",);
      expect(body.code.length,).toBeGreaterThan(0,);
      expect(body.meta.api_version,).toBe("1",);
    }
  });
});

describe("envelope constants", () => {
  test("API_VERSION is the v1 string and API_META carries only it", () => {
    expect(API_VERSION,).toBe("1",);
    expect(API_META,).toEqual({ api_version: "1", },);
    expect(Object.keys(API_META,),).toEqual(["api_version",],);
  });
});

/** Assert a helper's wire contract on one response. */
async function expectErrorShape(
  res: Response,
  expected: { status: number; code: string; error: string; data?: Record<string, unknown> },
) {
  expect(res.status,).toBe(expected.status,);
  const body = await res.json() as ErrorBody;
  expect(body.error,).toBe(expected.error,);
  expect(body.code,).toBe(expected.code,);
  expect(body.meta,).toEqual({ api_version: API_VERSION, },);
  if (expected.data === undefined) {
    expect(Object.hasOwn(body, "data",),).toBe(false,);
  } else {
    expect(body.data,).toEqual(expected.data,);
  }
}

describe("http-utils error helpers", () => {
  const cases: {
    name: string;
    make: () => Response;
    status: number;
    code: string;
    error: string;
    data?: Record<string, unknown>;
  }[] = [
    {
      name: "badRequestResponse",
      make: () => badRequestResponse("bad input",),
      status: 400,
      code: "BAD_REQUEST",
      error: "bad input",
    },
    {
      name: "notFoundResponse default message",
      make: () => notFoundResponse(),
      status: 404,
      code: "NOT_FOUND",
      error: "Not found",
    },
    {
      name: "notFoundResponse custom message",
      make: () => notFoundResponse("Gone fishing",),
      status: 404,
      code: "NOT_FOUND",
      error: "Gone fishing",
    },
    {
      name: "unauthorizedResponse default message",
      make: () => unauthorizedResponse(),
      status: 401,
      code: "UNAUTHORIZED",
      error: "Unauthorized",
    },
    {
      name: "unauthorizedResponse custom message",
      make: () => unauthorizedResponse("Sign in first",),
      status: 401,
      code: "UNAUTHORIZED",
      error: "Sign in first",
    },
    {
      name: "forbiddenResponse default message",
      make: () => forbiddenResponse(),
      status: 403,
      code: "FORBIDDEN",
      error: "Forbidden",
    },
    {
      name: "forbiddenResponse custom message",
      make: () => forbiddenResponse("No entry",),
      status: 403,
      code: "FORBIDDEN",
      error: "No entry",
    },
    {
      name: "emotionJobNotFoundResponse default message",
      make: () => emotionJobNotFoundResponse(),
      status: 404,
      code: "NOT_FOUND",
      error: "Job not found",
    },
    {
      name: "notOwnerResponse default entity",
      make: () => notOwnerResponse(),
      status: 404,
      code: "NOT_FOUND",
      error: "Resource not found or not owner",
    },
    {
      name: "notOwnerResponse custom entity",
      make: () => notOwnerResponse("Timeline",),
      status: 404,
      code: "NOT_FOUND",
      error: "Timeline not found or not owner",
    },
    {
      name: "conflictResponse without data",
      make: () => conflictResponse("ambiguous target",),
      status: 409,
      code: "CONFLICT",
      error: "ambiguous target",
    },
    {
      name: "conflictResponse with data",
      make: () => conflictResponse("ambiguous target", { candidates: ["a", "b",], },),
      status: 409,
      code: "CONFLICT",
      error: "ambiguous target",
      data: { candidates: ["a", "b",], },
    },
    {
      name: "conflictResponse with empty data object",
      make: () => conflictResponse("ambiguous target", {},),
      status: 409,
      code: "CONFLICT",
      error: "ambiguous target",
      data: {},
    },
  ];

  for (const c of cases) {
    test(c.name, async () => {
      await expectErrorShape(c.make(), c,);
    },);
  }

  test("translators supply localized defaults but never override explicit messages", async () => {
    const t = (key: string,) => `T:${key}`;

    await expectErrorShape(notFoundResponse(undefined, t,), {
      status: 404,
      code: "NOT_FOUND",
      error: "T:errors.notFound",
    },);

    await expectErrorShape(notOwnerResponse("Timeline", t,), {
      status: 404,
      code: "NOT_FOUND",
      error: "Timeline T:errors.notFound",
    },);

    await expectErrorShape(unauthorizedResponse(undefined, t,), {
      status: 401,
      code: "UNAUTHORIZED",
      error: "T:errors.unauthorized",
    },);

    await expectErrorShape(forbiddenResponse(undefined, t,), {
      status: 403,
      code: "FORBIDDEN",
      error: "T:errors.forbidden",
    },);

    await expectErrorShape(emotionJobNotFoundResponse(t,), {
      status: 404,
      code: "NOT_FOUND",
      error: "T:characters.emotionJobNotFound",
    },);

    await expectErrorShape(notFoundResponse("explicit", t,), {
      status: 404,
      code: "NOT_FOUND",
      error: "explicit",
    },);

    await expectErrorShape(unauthorizedResponse("explicit", t,), {
      status: 401,
      code: "UNAUTHORIZED",
      error: "explicit",
    },);

    await expectErrorShape(forbiddenResponse("explicit", t,), {
      status: 403,
      code: "FORBIDDEN",
      error: "explicit",
    },);
  });
});

describe("requireAuth", () => {
  test("an anonymous context answers the byte-identical 401 requireUserId builds", async () => {
    const auth = requireAuth({},);
    expect(auth,).toBeInstanceOf(Response,);
    expect((auth as Response).status,).toBe(401,);
    const fromAuth = await (auth as Response).text();
    const fromRequire = await (requireUserId({},) as Response).text();
    expect(fromAuth,).toBe(fromRequire,);
  });

  test("an authenticated context returns userId, userRole and translator together", () => {
    const t = (key: string,) => `T:${key}`;
    const auth = requireAuth({ userId: "u1", userRole: "admin", t, },);
    expect(auth,).not.toBeInstanceOf(Response,);
    expect((auth as Exclude<typeof auth, Response>).userId,).toBe("u1",);
    expect((auth as Exclude<typeof auth, Response>).userRole,).toBe("admin",);
    expect((auth as Exclude<typeof auth, Response>).t?.("errors.unauthorized",),).toBe("T:errors.unauthorized",);
  });

  test("a bare userId still passes through with null role and undefined translator", () => {
    const auth = requireAuth({ userId: "u2", },);
    expect(auth,).not.toBeInstanceOf(Response,);
    const fields = auth as Exclude<typeof auth, Response>;
    expect(fields.userId,).toBe("u2",);
    expect(fields.userRole,).toBeNull();
    expect(fields.t,).toBeUndefined();
  });
});
