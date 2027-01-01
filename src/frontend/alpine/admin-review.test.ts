// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import { adminReview, } from "./admin-review";
import { t, } from "./i18n";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock; showToast?: (...args: unknown[]) => void };
const originalFetch = g.apiFetch;
const originalToast = g.showToast;

let handler: ApiFetchMock = async () => Response.json({},);
let toasts: { type: string; message: string }[] = [];

beforeEach(() => {
  toasts = [];
  handler = async () => Response.json({},);
  g.apiFetch = async (url, opts,) => {
    const res = await handler(url, opts,);
    if (res.ok) { return res; }
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text,);
    } catch {
      // plain-text error body
    }

    throw Object.assign(new Error(`HTTP ${res.status}`,), { status: res.status, body, },);
  };

  g.showToast = (type, message,) => {
    toasts.push({ type: String(type,), message: String(message,), },);
  };

  adminReview.reviewFlags = [];
  adminReview.reviewTotal = 0;
  adminReview.reviewStatus = "pending";
  adminReview.reviewResolution = {};
  adminReview.loadingReview = false;
  adminReview.reviewError = "";
},);

afterEach(() => {
  g.apiFetch = originalFetch;
  g.showToast = originalToast;
},);

test("loadReview stores queue rows and stats", async () => {
  const flag = {
    id: "f-1",
    reporterId: "u-1",
    contentType: "message",
    contentId: "m-1",
    chatId: "c-1",
    worldId: null,
    flagReason: "spam",
    description: null,
    status: "pending",
    resolution: null,
    resolvedBy: null,
    resolvedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
  };

  handler = async (url,) =>
    String(url,).includes("/stats",)
      ? Response.json({
        pending: 1,
        total: 2,
        dismissed: 0,
        resolved: 1,
        falsePositiveRate: 0,
        daily: [],
        topContentTypes: [],
      },)
      : Response.json({ data: { flags: [flag,], total: 1, }, },);

  await adminReview.loadReview();

  expect(adminReview.reviewFlags,).toEqual([flag,],);
  expect(adminReview.reviewTotal,).toBe(1,);
  expect(adminReview.reviewStats.pending,).toBe(1,);
  expect(adminReview.loadingReview,).toBe(false,);
});

test("loadReview surfaces malformed JSON and clears the loading flag", async () => {
  handler = async () => new Response("not-json", { status: 200, headers: { "Content-Type": "application/json", }, },);

  await adminReview.loadReview();

  expect(adminReview.loadingReview,).toBe(false,);
  expect(adminReview.reviewError,).toBe(t("errors.loadFailed",),);
});

test("loadReview surfaces the server reason and clears it on retry", async () => {
  handler = async () => {
    throw Object.assign(new Error("HTTP 503",), { status: 503, body: { error: "queue unavailable", }, },);
  };

  await adminReview.loadReview();

  expect(adminReview.reviewError,).toBe("queue unavailable",);
  expect(adminReview.loadingReview,).toBe(false,);

  handler = async (url,) =>
    String(url,).includes("/stats",)
      ? Response.json({
        pending: 0,
        total: 0,
        dismissed: 0,
        resolved: 0,
        falsePositiveRate: 0,
        daily: [],
        topContentTypes: [],
      },)
      : Response.json({ data: { flags: [], total: 0, }, },);

  await adminReview.loadReview();

  expect(adminReview.reviewError,).toBe("",);
});

test("loadReview discards a stale response that resolves after a newer load", async () => {
  const firstQueue = Promise.withResolvers<Response>();
  let queueCalls = 0;
  const flag = {
    id: "f-1",
    reporterId: "u-1",
    contentType: "message",
    contentId: "m-1",
    chatId: null,
    worldId: null,
    flagReason: "spam",
    description: null,
    status: "pending",
    resolution: null,
    resolvedBy: null,
    resolvedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
  };

  handler = async (url,) => {
    if (String(url,).includes("/stats",)) {
      return Response.json({
        pending: 0,
        total: 0,
        dismissed: 0,
        resolved: 0,
        falsePositiveRate: 0,
        daily: [],
        topContentTypes: [],
      },);
    }

    queueCalls++;
    if (queueCalls === 1) { return firstQueue.promise; }
    return Response.json({ data: { flags: [{ ...flag, id: "f-new", },], total: 1, }, },);
  };

  const first = adminReview.loadReview();
  adminReview.reviewStatus = "resolved";
  await adminReview.loadReview();
  firstQueue.resolve(Response.json({ data: { flags: [{ ...flag, id: "f-old", },], total: 9, }, },),);

  await first;

  expect(adminReview.reviewFlags.map((f,) => f.id),).toEqual(["f-new",],);
  expect(adminReview.reviewTotal,).toBe(1,);
  expect(adminReview.loadingReview,).toBe(false,);
});

test("resolveFlag posts resolution, clears the draft and reloads", async () => {
  adminReview.loadReview = async () => {};
  adminReview.reviewResolution["f-1"] = "重复";
  handler = async () => Response.json({ ok: true, },);

  await adminReview.resolveFlag("f-1", "resolved",);

  expect(toasts,).toEqual([{ type: "success", message: "Flag resolved", },],);
  expect(adminReview.reviewResolution["f-1"],).toBe("",);
});

test("resolveFlag preserves the server reason and falls back to the generic message", async () => {
  handler = async () => Response.json({ message: "denied", }, { status: 403, },);
  await adminReview.resolveFlag("f-1", "dismissed",);
  expect(toasts,).toEqual([{ type: "error", message: "denied", },],);

  toasts = [];
  handler = async () => Response.json({}, { status: 500, },);
  await adminReview.resolveFlag("f-1", "dismissed",);
  expect(toasts,).toEqual([{ type: "error", message: t("toasts.failed",), },],);

  toasts = [];
  handler = async () => {
    throw new Error("offline",);
  };

  await adminReview.resolveFlag("f-1", "dismissed",);
  expect(toasts,).toEqual([{ type: "error", message: t("toasts.failed",), },],);
});
