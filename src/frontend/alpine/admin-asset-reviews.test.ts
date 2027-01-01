// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import type { ApiFetchMock, } from "../tests/test-types";
import {
  adminAssetReviews,
  ASSET_REVIEW_MAX_LIMIT,
  ASSET_REVIEW_PAGE_SIZE,
  ASSET_REVIEW_STATES,
  type AssetReviewRow,
  assetReviewsQuery,
} from "./admin-asset-reviews";
import { t, } from "./i18n";

const g = globalThis as unknown as {
  apiFetch?: ApiFetchMock;
  showToast?: (...args: unknown[]) => void;
  openAssetPreviewById?: (id: string,) => Promise<void> | void;
};

const originalFetch = g.apiFetch;
const originalToast = g.showToast;
const originalPreview = g.openAssetPreviewById;

let calls: { url: string; opts?: RequestInit }[] = [];
let toasts: { type: string; message: string }[] = [];
let handler: ApiFetchMock = async () => Response.json([],);

function row(overrides: Partial<AssetReviewRow> = {},): AssetReviewRow {
  return {
    id: "rev-1",
    asset_id: "asset-1",
    state: "flagged",
    reviewer_id: "u-1",
    reason: "spam",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

function rows(count: number,): AssetReviewRow[] {
  return Array.from({ length: count, }, (_, index,) => row({ id: `rev-${index}`, asset_id: `asset-${index}`, },),);
}

beforeEach(() => {
  calls = [];
  toasts = [];
  handler = async () => Response.json([],);
  g.apiFetch = async (url, opts,) => {
    calls.push({ url, opts, },);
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

  adminAssetReviews.assetReviews = [];
  adminAssetReviews.assetReviewState = "flagged";
  adminAssetReviews.assetReviewOffset = 0;
  adminAssetReviews.assetReviewLimit = ASSET_REVIEW_PAGE_SIZE;
  adminAssetReviews.loadingAssetReviews = false;
  adminAssetReviews.assetReviewsError = "";
  adminAssetReviews.assetReviewReasons = {};
  adminAssetReviews.assetReviewBusy = {};
},);

afterEach(() => {
  g.apiFetch = originalFetch;
  g.showToast = originalToast;
  g.openAssetPreviewById = originalPreview;
},);

test("defaults to the flagged queue and loads one bounded page", async () => {
  const flagged = row();
  handler = async () => Response.json([flagged,],);

  await adminAssetReviews.loadAssetReviews();

  expect(calls.map((call,) => call.url),).toEqual([
    "/api/v1/admin/asset-reviews?state=flagged&limit=50&offset=0",
  ],);

  expect(adminAssetReviews.assetReviews,).toEqual([flagged,],);
  expect(adminAssetReviews.assetReviewState,).toBe("flagged",);
  expect(adminAssetReviews.loadingAssetReviews,).toBe(false,);
  expect(adminAssetReviews.assetReviewsError,).toBe("",);
});

test("assetReviewsQuery clamps limits, offsets and unknown states", () => {
  expect(
    assetReviewsQuery({ state: "bogus", limit: 999, offset: -5, },),
  ).toBe("state=flagged&limit=200&offset=0",);

  expect(assetReviewsQuery({ state: "approved", limit: 0, offset: 2.9, },),).toBe(
    "state=approved&limit=1&offset=2",
  );

  expect(assetReviewsQuery({},),).toBe(
    `state=flagged&limit=${ASSET_REVIEW_PAGE_SIZE}&offset=0`,
  );

  expect(ASSET_REVIEW_MAX_LIMIT,).toBe(200,);
  expect(ASSET_REVIEW_STATES,).toEqual(["none", "flagged", "approved", "rejected",],);
});

test("switching the state filter resets the offset and reloads", async () => {
  adminAssetReviews.assetReviewOffset = 100;
  handler = async () => Response.json([],);

  await adminAssetReviews.setAssetReviewState("approved",);

  expect(adminAssetReviews.assetReviewState,).toBe("approved",);
  expect(adminAssetReviews.assetReviewOffset,).toBe(0,);
  expect(calls[0]?.url,).toBe("/api/v1/admin/asset-reviews?state=approved&limit=50&offset=0",);
});

test("paging advances by limit and stops on a short page", async () => {
  handler = async () => Response.json(rows(ASSET_REVIEW_PAGE_SIZE,),);
  await adminAssetReviews.loadAssetReviews();
  expect(adminAssetReviews.assetReviewHasPrev(),).toBe(false,);
  expect(adminAssetReviews.assetReviewHasNext(),).toBe(true,);

  handler = async () => Response.json([row({ id: "rev-50", asset_id: "asset-50", },),],);
  await adminAssetReviews.nextAssetReviewsPage();
  expect(calls[1]?.url,).toBe("/api/v1/admin/asset-reviews?state=flagged&limit=50&offset=50",);
  expect(adminAssetReviews.assetReviewOffset,).toBe(50,);
  expect(adminAssetReviews.assetReviewHasPrev(),).toBe(true,);
  expect(adminAssetReviews.assetReviewHasNext(),).toBe(false,);

  await adminAssetReviews.nextAssetReviewsPage();
  expect(calls,).toHaveLength(2,);

  handler = async () => Response.json(rows(ASSET_REVIEW_PAGE_SIZE,),);
  await adminAssetReviews.prevAssetReviewsPage();
  expect(calls[2]?.url,).toBe("/api/v1/admin/asset-reviews?state=flagged&limit=50&offset=0",);
  expect(adminAssetReviews.assetReviewOffset,).toBe(0,);
});

test("approve posts the optional reason and reloads the queue from the server", async () => {
  let queueLoads = 0;
  handler = async (url,) => {
    if (String(url,).includes("/review/approve",)) { return Response.json(row({ state: "approved", },),); }
    queueLoads += 1;
    return Response.json([row({ state: queueLoads === 1 ? "flagged" : "approved", },),],);
  };

  await adminAssetReviews.loadAssetReviews();
  adminAssetReviews.assetReviewReasons["asset-1"] = "  looks fine  ";
  await adminAssetReviews.approveAssetReview("asset-1",);

  const post = calls.find((call,) => call.url.includes("/review/approve",));
  expect(post?.url,).toBe("/api/v1/assets/asset-1/review/approve",);
  expect(post?.opts?.method,).toBe("POST",);
  expect(post?.opts?.headers,).toEqual({ "Content-Type": "application/json", },);
  expect(JSON.parse(String(post?.opts?.body,),),).toEqual({ reason: "looks fine", },);
  expect(calls.at(-1,)?.url,).toBe("/api/v1/admin/asset-reviews?state=flagged&limit=50&offset=0",);
  expect(adminAssetReviews.assetReviews[0]?.state,).toBe("approved",);
  expect(adminAssetReviews.assetReviewReasons["asset-1"],).toBe("",);
  expect(toasts,).toEqual([{ type: "success", message: t("admin.assetReviews.approvedToast",), },],);
});

test("approve without a note sends an empty body", async () => {
  handler = async () => Response.json([row(),],);
  await adminAssetReviews.loadAssetReviews();
  handler = async (url,) => {
    if (String(url,).includes("/review/approve",)) { return Response.json(row({ state: "approved", },),); }
    return Response.json([row({ state: "approved", },),],);
  };

  await adminAssetReviews.approveAssetReview("asset-1",);

  const post = calls.find((call,) => call.url.includes("/review/approve",));
  expect(JSON.parse(String(post?.opts?.body,),),).toEqual({},);
});

test("reject refuses an empty reason without calling the API", async () => {
  adminAssetReviews.assetReviews = [row(),];
  adminAssetReviews.assetReviewReasons["asset-1"] = "   ";

  await adminAssetReviews.rejectAssetReview("asset-1",);

  expect(calls,).toHaveLength(0,);
  expect(toasts,).toEqual([{ type: "error", message: t("admin.assetReviews.reasonRequired",), },],);
  expect(adminAssetReviews.assetReviews,).toHaveLength(1,);
});

test("reject posts the trimmed reason and reloads the queue", async () => {
  let queueLoads = 0;
  handler = async (url,) => {
    if (String(url,).includes("/review/reject",)) { return Response.json(row({ state: "rejected", },),); }
    queueLoads += 1;
    return Response.json([row({ state: queueLoads === 1 ? "flagged" : "rejected", },),],);
  };

  await adminAssetReviews.loadAssetReviews();
  adminAssetReviews.assetReviewReasons["asset-1"] = " too spicy ";
  await adminAssetReviews.rejectAssetReview("asset-1",);

  const post = calls.find((call,) => call.url.includes("/review/reject",));
  expect(post?.url,).toBe("/api/v1/assets/asset-1/review/reject",);
  expect(post?.opts?.method,).toBe("POST",);
  expect(JSON.parse(String(post?.opts?.body,),),).toEqual({ reason: "too spicy", },);
  expect(calls.at(-1,)?.url,).toContain("/api/v1/admin/asset-reviews?",);
  expect(adminAssetReviews.assetReviews[0]?.state,).toBe("rejected",);
  expect(adminAssetReviews.assetReviewReasons["asset-1"],).toBe("",);
  expect(toasts,).toEqual([{ type: "success", message: t("admin.assetReviews.rejectedToast",), },],);
});

test("403 and 400 load failures render localized errors and preserve the list", async () => {
  handler = async () => Response.json([row(),],);
  await adminAssetReviews.loadAssetReviews();

  handler = async () => Response.json({ error: "Forbidden", }, { status: 403, },);
  await adminAssetReviews.loadAssetReviews();
  expect(adminAssetReviews.assetReviewsError,).toBe(t("errors.forbidden",),);
  expect(adminAssetReviews.assetReviews,).toHaveLength(1,);
  expect(adminAssetReviews.loadingAssetReviews,).toBe(false,);

  handler = async () => Response.json({ error: "Bad request", }, { status: 400, },);
  await adminAssetReviews.loadAssetReviews();
  expect(adminAssetReviews.assetReviewsError,).toBe(t("errors.badRequest",),);
  expect(adminAssetReviews.assetReviews,).toHaveLength(1,);

  handler = async () => Response.json([row({ id: "rev-2", },),],);
  await adminAssetReviews.loadAssetReviews();
  expect(adminAssetReviews.assetReviewsError,).toBe("",);
  expect(adminAssetReviews.assetReviews.map((item,) => item.id),).toEqual(["rev-2",],);
});

test("action failures keep the list, preserve the draft and toast a localized error", async () => {
  handler = async () => Response.json([row(),],);
  await adminAssetReviews.loadAssetReviews();
  adminAssetReviews.assetReviewReasons["asset-1"] = "keep me";

  handler = async () => Response.json({}, { status: 403, },);
  await adminAssetReviews.approveAssetReview("asset-1",);
  expect(toasts,).toEqual([{ type: "error", message: t("errors.forbidden",), },],);
  expect(adminAssetReviews.assetReviews,).toHaveLength(1,);
  expect(adminAssetReviews.assetReviewReasons["asset-1"],).toBe("keep me",);

  toasts = [];
  handler = async () => Response.json({}, { status: 400, },);
  await adminAssetReviews.rejectAssetReview("asset-1",);
  expect(toasts,).toEqual([{ type: "error", message: t("errors.badRequest",), },],);
  expect(adminAssetReviews.assetReviews,).toHaveLength(1,);
});

test("a malformed queue response surfaces a load error without clobbering rows", async () => {
  adminAssetReviews.assetReviews = [row(),];
  handler = async () => new Response("not json", { status: 200, },);

  await adminAssetReviews.loadAssetReviews();

  expect(adminAssetReviews.assetReviewsError,).toBe(t("errors.loadFailed",),);
  expect(adminAssetReviews.assetReviews,).toHaveLength(1,);
});

test("preview delegates to the shared asset preview by id without extra fetches", async () => {
  const opened: string[] = [];
  g.openAssetPreviewById = async (id: string,) => {
    opened.push(id,);
  };

  await adminAssetReviews.previewAssetReview("asset/1",);

  expect(opened,).toEqual(["asset/1",],);
  expect(calls,).toHaveLength(0,);
});

test("the review panel renders server strings with x-text and never x-html", () => {
  const html = readFileSync(
    join(import.meta.dir, "..", "..", "components", "admin", "asset-review-panel.html",),
    "utf8",
  );

  expect(html,).not.toContain("x-html",);
  expect(html,).toContain('x-text="row.asset_id"',);
  expect(html,).toContain('x-text="row.state"',);
  expect(html,).toContain("x-text=\"row.reason ?? ''\"",);
  expect(html,).toContain("x-text=\"row.reviewer_id ?? ''\"",);
  expect(html,).toContain('x-text="row.created_at"',);
  expect(html,).toContain('x-text="row.updated_at"',);
  expect(html,).toContain('x-text="assetReviewsError"',);
});

test("admin view includes the review panel and the shared preview modal", () => {
  const view = readFileSync(join(import.meta.dir, "..", "..", "views", "admin.html",), "utf8",);
  expect(view,).toContain("admin/asset-review-panel.html",);
  expect(view,).toContain("asset-preview-modal.html",);
});
