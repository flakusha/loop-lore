// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct behavioural tests for the shared chat-branch route helpers.
 * Fake Elysia contexts only — no DB, no network, no app boot.
 */
import { describe, expect, test, } from "bun:test";
import type { Context, } from "elysia";
import { API_META, HttpStatus, jsonCreated, } from "../http-utils";
import { branchRoute, statusFor, } from "./branch-shared";

function fakeCtx(
  userId: unknown = "u1",
  params: Record<string, string> = { id: "c1", branchId: "b1", },
): Context {
  return { userId, params, } as unknown as Context;
}

describe("statusFor", () => {
  test("maps known service codes and defaults to 400", () => {
    expect(statusFor("not_found",),).toBe(HttpStatus.NotFound,);
    expect(statusFor("forbidden",),).toBe(HttpStatus.Forbidden,);
    expect(statusFor("bad_request",),).toBe(HttpStatus.BadRequest,);
    expect(statusFor("conflict",),).toBe(HttpStatus.BadRequest,);
    expect(statusFor("unknown_code",),).toBe(400,);
  });
});

describe("branchRoute", () => {
  test("returns 401 when the context carries no userId", async () => {
    let called = false;
    const handler = branchRoute(async () => {
      called = true;
      return { ok: true, };
    },);

    const res = await handler(fakeCtx(null,),) as Response;
    expect(res.status,).toBe(HttpStatus.Unauthorized,);
    expect(await res.json(),).toEqual({
      error: "Unauthorized",
      code: "UNAUTHORIZED",
      meta: API_META,
    },);

    expect(called,).toBe(false,);
  });

  test("returns 401 when the userId field is absent", async () => {
    const handler = branchRoute(async () => ({ ok: true, }));

    const res = await handler({ params: { id: "c1", }, } as unknown as Context,) as Response;
    expect(res.status,).toBe(HttpStatus.Unauthorized,);
  });

  test("short-circuits on a ready-made Response from run", async () => {
    const shortCircuit = new Response("invalid query", { status: 400, },);
    let envelopeCalled = false;
    const handler = branchRoute(
      async () => shortCircuit,
      () => {
        envelopeCalled = true;
        return new Response("unexpected",);
      },
    );

    const res = await handler(fakeCtx("u1",),);
    expect(res,).toBe(shortCircuit,);
    expect(envelopeCalled,).toBe(false,);
  });

  test("maps service errors through jsonError with statusFor", async () => {
    const handler = branchRoute(async () => ({ code: "not_found", message: "Branch missing", }));
    const res = await handler(fakeCtx("u1",),) as Response;
    expect(res.status,).toBe(HttpStatus.NotFound,);
    expect(await res.json(),).toEqual({
      error: "Branch missing",
      code: "not_found",
      meta: API_META,
    },);
  });

  test("maps forbidden service errors to 403 and unknown codes to 400", async () => {
    const forbiddenHandler = branchRoute(async () => ({ code: "forbidden", message: "No access", }));
    const forbidden = await forbiddenHandler(fakeCtx("u1",),) as Response;
    expect(forbidden.status,).toBe(HttpStatus.Forbidden,);
    expect(await forbidden.json(),).toEqual({
      error: "No access",
      code: "forbidden",
      meta: API_META,
    },);

    const badHandler = branchRoute(async () => ({ code: "weird", message: "Bad input", }));
    const bad = await badHandler(fakeCtx("u1",),) as Response;
    expect(bad.status,).toBe(HttpStatus.BadRequest,);
    expect(await bad.json(),).toEqual({
      error: "Bad input",
      code: "weird",
      meta: API_META,
    },);
  });

  test("passes params and actorId to run and wraps the payload in 200 { data }", async () => {
    const ctxRef = fakeCtx("u1",);
    let seenParams: unknown;
    let seenActor: unknown;
    let seenCtx: unknown;
    const handler = branchRoute(async (params, actorId, ctx,) => {
      seenParams = params;
      seenActor = actorId;
      seenCtx = ctx;
      return { id: "b1", name: "Main", };
    },);

    const res = await handler(ctxRef,) as Response;
    expect(seenParams,).toEqual({ id: "c1", branchId: "b1", },);
    expect(seenActor,).toBe("u1",);
    expect(seenCtx,).toBe(ctxRef,);
    expect(res.status,).toBe(HttpStatus.OK,);
    expect(await res.json(),).toEqual({
      data: { id: "b1", name: "Main", },
      meta: API_META,
    },);
  });

  test("honours a custom envelope override for 201", async () => {
    const handler = branchRoute(
      async () => ({ id: "b1", name: "Fork", }),
      (payload,) => jsonCreated(payload,),
    );

    const res = await handler(fakeCtx("u1",),) as Response;
    expect(res.status,).toBe(HttpStatus.Created,);
    expect(await res.json(),).toEqual({ id: "b1", name: "Fork", meta: API_META, },);
  });
});
