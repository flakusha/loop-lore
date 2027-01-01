// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the TUI asset-review commands. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import * as api from "../content-api";
import { ASSET_REVIEW_COMMANDS, dispatchAssetReviewCommand, } from "./asset-review-commands";
import { routeClientCommand, } from "./client-commands";
import type { ChatHost, ChatMessage, } from "./types";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];
let failStatus: number | undefined;
let failReason = "admin.character required";

/** Stub a successful `{ data }` envelope response while recording calls. */
function stub(payload: unknown,): void {
  calls.length = 0;
  failStatus = undefined;
  failReason = "admin.character required";
  api.setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      if (failStatus !== undefined) {
        const error = Object.assign(new Error("refused",), { body: { error: failReason, }, },);
        return Promise.resolve({ ok: false, error, status: failStatus, },) as Promise<FetchResult<T>>;
      }

      return Promise.resolve({ ok: true, data: { data: payload, }, status: 200, headers: new Headers(), },) as Promise<
        FetchResult<T>
      >;
    },
  );
}

/** Stub a refused response with `status` and server error body. */
function refused(status: number, reason = "admin.character required",): void {
  stub(null,);
  failStatus = status;
  failReason = reason;
}

/** @param body - request body captured by the fetch stub */
function bodyReason(body: unknown,): string | undefined {
  if (body !== null && typeof body === "object" && "reason" in body) {
    return typeof body.reason === "string" ? body.reason : undefined;
  }

  return undefined;
}

/** Minimal host capturing transcript lines and errors. */
function makeHost(): ChatHost & { shown: string[]; errors: string[] } {
  const shown: string[] = [];
  const errors: string[] = [];
  const noop = (): void => {};
  return {
    requestRender: noop,
    chatId: "chat-1",
    messages: [] as ChatMessage[],
    isSending: false,
    sessionToken: "tok",
    sendTimeoutMs: 300_000,
    addMessage: (message: ChatMessage,) => shown.push(message.content,),
    setMessages: noop,
    scrollToBottom: noop,
    showTyping: noop,
    hideTyping: noop,
    showError: (message: string,) => errors.push(message,),
    shown,
    errors,
  };
}

afterEach(() => {
  api.setFetch(safeFetch,);
  calls.length = 0;
  failStatus = undefined;
  failReason = "admin.character required";
},);

describe("ASSET_REVIEW_COMMANDS", () => {
  it("advertises the asset-review command descriptor", () => {
    expect(ASSET_REVIEW_COMMANDS,).toEqual([
      { name: "asset-review", descriptionKey: "commands.assetReview", },
    ],);
  });
});

describe("dispatchAssetReviewCommand", () => {
  it("returns false for unowned commands and sibling asset commands", async () => {
    stub({ unexpected: true, },);
    const host = makeHost();
    expect(await dispatchAssetReviewCommand(host, "/assets a1",),).toBe(false,);
    expect(await dispatchAssetReviewCommand(host, "/asset-reviewer a1",),).toBe(false,);
    expect(await dispatchAssetReviewCommand(host, "/mem",),).toBe(false,);
    expect(calls,).toEqual([],);
    expect(host.errors,).toEqual([],);
  });

  it("GETs the review state and renders the server record", async () => {
    stub({ asset_id: "a1", state: "flagged", reviewer_id: "r1", reason: "spam", },);
    const host = makeHost();
    expect(await dispatchAssetReviewCommand(host, "/asset-review a1",),).toBe(true,);
    expect(calls[0]?.url,).toContain("/api/v1/assets/a1/review",);
    expect(calls[0]?.url,).not.toContain("/review/",);
    expect(calls[0]?.options.method ?? "GET",).toBe("GET",);
    expect(calls[0]?.options.auth,).toEqual({ sessionToken: "tok", },);
    expect(host.shown,).toEqual(["Asset review a1: flagged (reviewer: r1, reason: spam)",],);
    expect(host.errors,).toEqual([],);
  });

  it("renders records without reviewer or reason and handles null", async () => {
    stub({ asset_id: "a1", state: "none", },);
    const host = makeHost();
    await dispatchAssetReviewCommand(host, "/asset-review a1",);
    expect(host.shown,).toEqual(["Asset review a1: none",],);

    stub(null,);
    await dispatchAssetReviewCommand(host, "/asset-review a1",);
    expect(host.shown,).toEqual(["Asset review a1: none", "No review record for a1.",],);
  });

  it("POSTs flag/approve/reject with method, url, body and token", async () => {
    const cases = [
      {
        text: "/asset-review a1 flag bad stuff",
        path: "/assets/a1/review/flag",
        reason: "bad stuff",
        record: { asset_id: "a1", state: "flagged", reviewer_id: "r1", reason: "bad stuff", },
      },
      {
        text: "/asset-review a1 approve",
        path: "/assets/a1/review/approve",
        reason: undefined,
        record: { asset_id: "a1", state: "approved", reviewer_id: "r1", reason: null, },
      },
      {
        text: "/asset-review a1 reject spam",
        path: "/assets/a1/review/reject",
        reason: "spam",
        record: { asset_id: "a1", state: "rejected", reviewer_id: "r1", reason: "spam", },
      },
    ] as const;

    for (const item of cases) {
      stub(item.record,);
      const host = makeHost();
      expect(await dispatchAssetReviewCommand(host, item.text,),).toBe(true,);
      expect(calls,).toHaveLength(1,);
      expect(calls[0]?.options.method,).toBe("POST",);
      expect(calls[0]?.url,).toContain(`/api/v1${item.path}`,);
      expect(bodyReason(calls[0]?.options.body,),).toBe(item.reason,);
      expect(calls[0]?.options.auth,).toEqual({ sessionToken: "tok", },);
      expect(host.errors,).toEqual([],);
      expect(host.shown[0],).toContain(item.record.state,);
    }
  });

  it("renders the server state, not the requested action", async () => {
    stub({ asset_id: "a1", state: "flagged", reviewer_id: "r9", reason: "held", },);
    const host = makeHost();
    await dispatchAssetReviewCommand(host, "/asset-review a1 approve",);
    expect(host.shown,).toEqual(["Asset review a1: flagged (reviewer: r9, reason: held)",],);
    expect(host.shown[0],).not.toContain("approved",);
  });

  it("requires a reason for flag and reject before any fetch", async () => {
    stub({ unexpected: true, },);
    const host = makeHost();
    for (const text of ["/asset-review a1 flag", "/asset-review a1 reject", "/asset-review a1 reject   ",]) {
      expect(await dispatchAssetReviewCommand(host, text,),).toBe(true,);
    }

    expect(calls,).toEqual([],);
    expect(host.shown,).toEqual([],);
    expect(host.errors,).toHaveLength(3,);
  });

  it("rejects missing asset ids and unknown actions before any fetch", async () => {
    stub({ unexpected: true, },);
    const host = makeHost();
    for (const text of ["/asset-review", "/asset-review a1 bogus reason",]) {
      expect(await dispatchAssetReviewCommand(host, text,),).toBe(true,);
    }

    expect(calls,).toEqual([],);
    expect(host.shown,).toEqual([],);
    expect(host.errors,).toHaveLength(2,);
    expect(host.errors.every((error,) => error.includes("Usage: /asset-review",)),).toBe(true,);
  });

  it("surfaces 403 and 401 failures without throwing", async () => {
    const host = makeHost();
    refused(403, "admin.character required",);
    expect(await dispatchAssetReviewCommand(host, "/asset-review a1",),).toBe(true,);
    expect(host.errors,).toEqual(["admin.character required",],);
    expect(host.shown,).toEqual([],);

    refused(401,);
    expect(await dispatchAssetReviewCommand(host, "/asset-review a1 flag spam",),).toBe(true,);
    expect(host.errors,).toHaveLength(2,);
    expect(host.errors[1],).toContain("Session expired",);
    expect(host.shown,).toEqual([],);
  });
});

describe("routeClientCommand wiring", () => {
  it("routes /asset-review through the client command dispatcher", async () => {
    stub({ asset_id: "a2", state: "approved", },);
    const host = makeHost();
    expect(await routeClientCommand(host, "/asset-review a2",),).toBe(true,);
    expect(calls[0]?.url,).toContain("/api/v1/assets/a2/review",);
    expect(host.shown,).toEqual(["Asset review a2: approved",],);
  });
});
