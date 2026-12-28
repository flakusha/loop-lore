// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";

// ISOLATED-only: mock.module is process-global and poisons later files'
// `./htmx` / `../ui` imports without --isolate (cross-file contamination).
// admin-approvals imports both bindings directly (unlike the globalThis-seam
// admin modules), so the module seams are the only testable surface.
interface Call {
  url: string;
  opts?: RequestInit;
}

const calls: Call[] = [];
const toasts: { type: string; message: string }[] = [];
let handler: (url: string, opts?: RequestInit,) => Promise<Response> = async () => Response.json({ data: [], },);

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: async (url: string, opts?: RequestInit,) => {
      calls.push({ url, opts, },);
      return handler(url, opts,);
    },
  }),);

  mock.module("../ui", () => ({
    showToast: (type: string, message: string,) => {
      toasts.push({ type, message, },);
    },
  }),);
}

// eslint-disable-next-line import/first
import { adminApprovals, } from "./admin-approvals";

const ROW = {
  id: "actor-1",
  display_name: "Ada",
  owner_id: "user-1",
  review_state: "pending",
  created_at: "2026-01-01T00:00:00Z",
  avatar_asset_id: "asset-1",
};

function resetState(): void {
  adminApprovals.pendingReviews = [];
  adminApprovals.loadingApprovals = false;
  adminApprovals.rejectionReasons = {};
  calls.length = 0;
  toasts.length = 0;
  handler = async () => Response.json({ data: [ROW,], },);
}

/**
 * Drain microtasks until the fire-and-forget loadApprovals() reload lands
 * (bounded; the reload's own completion is the awaited signal, no timers).
 */
async function flushReload(): Promise<void> {
  for (let i = 0; i < 100 && calls.length < 2; i++) {
    await Promise.resolve();
  }

  for (let i = 0; i < 100 && adminApprovals.loadingApprovals; i++) {
    await Promise.resolve();
  }
}

describeOrSkip("adminApprovals.loadApprovals", () => {
  beforeEach(resetState,);
  afterEach(resetState,);

  test("stores the pending rows and clears the loading flag", async () => {
    await adminApprovals.loadApprovals();

    expect(calls[0]?.url,).toBe("/api/v1/characters/pending-reviews",);
    expect(adminApprovals.pendingReviews,).toEqual([ROW,],);
    expect(adminApprovals.loadingApprovals,).toBe(false,);
  });

  test("tolerates a payload without a data array", async () => {
    handler = async () => Response.json({},);

    await adminApprovals.loadApprovals();

    expect(adminApprovals.pendingReviews,).toEqual([],);
    expect(adminApprovals.loadingApprovals,).toBe(false,);
  });

  test("leaves the previous rows in place on a non-OK response", async () => {
    adminApprovals.pendingReviews = [ROW,];
    handler = async () => Response.json({ message: "boom", }, { status: 500, },);

    await adminApprovals.loadApprovals();

    expect(adminApprovals.pendingReviews,).toEqual([ROW,],);
    expect(adminApprovals.loadingApprovals,).toBe(false,);
  });

  test("swallows a malformed JSON body without clobbering rows", async () => {
    adminApprovals.pendingReviews = [ROW,];
    handler = async () => new Response("not json", { status: 200, },);

    await adminApprovals.loadApprovals();

    expect(adminApprovals.pendingReviews,).toEqual([ROW,],);
    expect(adminApprovals.loadingApprovals,).toBe(false,);
  });

  test("swallows a rejected fetch", async () => {
    handler = async () => {
      throw new Error("offline",);
    };

    await adminApprovals.loadApprovals();

    expect(adminApprovals.pendingReviews,).toEqual([],);
    expect(adminApprovals.loadingApprovals,).toBe(false,);
  });
},);

describeOrSkip("adminApprovals.approveCharacter", () => {
  beforeEach(resetState,);
  afterEach(resetState,);

  test("posts the approval, toasts success, clears the reason and reloads", async () => {
    adminApprovals.rejectionReasons["actor-1"] = "stale note";

    await adminApprovals.approveCharacter("actor-1",);
    await flushReload();

    expect(calls[0]?.url,).toBe("/api/v1/characters/actor-1/approve",);
    expect(calls[0]?.opts?.method,).toBe("POST",);
    expect(calls[0]?.opts?.body,).toBe("{}",);
    expect(toasts,).toEqual([{ type: "success", message: "Character approved", },],);
    expect(adminApprovals.rejectionReasons["actor-1"],).toBe("",);
    expect(calls[1]?.url,).toBe("/api/v1/characters/pending-reviews",);
    expect(adminApprovals.pendingReviews,).toEqual([ROW,],);
  });

  test("surfaces the server message on a failed approval and keeps the reason", async () => {
    adminApprovals.rejectionReasons["actor-1"] = "needs work";
    handler = async () => Response.json({ message: "Already reviewed", }, { status: 409, },);

    await adminApprovals.approveCharacter("actor-1",);

    expect(toasts,).toEqual([{ type: "error", message: "Already reviewed", },],);
    expect(adminApprovals.rejectionReasons["actor-1"],).toBe("needs work",);
    expect(calls.length,).toBe(1,);
  });

  test("falls back to a generic message when the error payload has none", async () => {
    handler = async () => Response.json({}, { status: 500, },);

    await adminApprovals.approveCharacter("actor-1",);

    expect(toasts,).toEqual([{ type: "error", message: "Failed", },],);
  });

  test("reports a network error when the fetch rejects", async () => {
    handler = async () => {
      throw new Error("offline",);
    };

    await adminApprovals.approveCharacter("actor-1",);

    expect(toasts,).toEqual([{ type: "error", message: "Network error", },],);
  });

  test("reports a network error when the error body is malformed", async () => {
    handler = async () => new Response("not json", { status: 500, },);

    await adminApprovals.approveCharacter("actor-1",);

    expect(toasts,).toEqual([{ type: "error", message: "Network error", },],);
  });
},);

describeOrSkip("adminApprovals.rejectCharacter", () => {
  beforeEach(resetState,);
  afterEach(resetState,);

  test("posts the reason, toasts success, clears the reason and reloads", async () => {
    adminApprovals.rejectionReasons["actor-1"] = "spam";

    await adminApprovals.rejectCharacter("actor-1", "spam",);
    await flushReload();

    expect(calls[0]?.url,).toBe("/api/v1/characters/actor-1/reject",);
    expect(calls[0]?.opts?.method,).toBe("POST",);
    expect(calls[0]?.opts?.body,).toBe('{"reason":"spam"}',);
    expect(toasts,).toEqual([{ type: "success", message: "Character rejected", },],);
    expect(adminApprovals.rejectionReasons["actor-1"],).toBe("",);
    expect(calls[1]?.url,).toBe("/api/v1/characters/pending-reviews",);
  });

  test("surfaces the server message on a failed rejection", async () => {
    handler = async () => Response.json({ message: "Already reviewed", }, { status: 409, },);

    await adminApprovals.rejectCharacter("actor-1", "spam",);

    expect(toasts,).toEqual([{ type: "error", message: "Already reviewed", },],);
    expect(calls.length,).toBe(1,);
  });

  test("falls back to a generic message when the error payload has none", async () => {
    handler = async () => Response.json({}, { status: 500, },);

    await adminApprovals.rejectCharacter("actor-1", "spam",);

    expect(toasts,).toEqual([{ type: "error", message: "Failed", },],);
  });

  test("reports a network error when the fetch rejects", async () => {
    handler = async () => {
      throw new Error("offline",);
    };

    await adminApprovals.rejectCharacter("actor-1", "spam",);

    expect(toasts,).toEqual([{ type: "error", message: "Network error", },],);
  });

  test("reports a network error when the error body is malformed", async () => {
    handler = async () => new Response("not json", { status: 500, },);

    await adminApprovals.rejectCharacter("actor-1", "spam",);

    expect(toasts,).toEqual([{ type: "error", message: "Network error", },],);
  });
},);
