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
  g.apiFetch = (url, opts,) => handler(url, opts,);
  g.showToast = (type, message,) => {
    toasts.push({ type: String(type,), message: String(message,), },);
  };

  adminReview.reviewFlags = [];
  adminReview.reviewTotal = 0;
  adminReview.reviewResolution = {};
  adminReview.loadingReview = false;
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

test("loadReview clears the loading flag on malformed JSON", async () => {
  handler = async () => new Response("not-json", { status: 200, headers: { "Content-Type": "application/json", }, },);

  await adminReview.loadReview();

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

test("resolveFlag localizes server and network errors", async () => {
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
  expect(toasts,).toEqual([{ type: "error", message: t("toasts.networkError",), },],);
});
