// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "../i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../../tests/test-types";
import { t, } from "../i18n";
import { newsState, } from "./news";
import type { ModelsState, NewsFamily, } from "./types";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock; showToast?: (...args: unknown[]) => void };
const originalFetch = g.apiFetch;
const originalToast = g.showToast;

const NEWS_URL = "/api/v1/admin/model-news";

let calls: { url: string; opts?: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);
let toasts: { type: string; message: string }[] = [];

function freshState(): ModelsState {
  return { ...newsState, } as unknown as ModelsState;
}

function family(dismissedIds: string[] = [],): NewsFamily {
  return {
    family: "hf-models",
    refreshedAt: "2026-12-30T00:00:00Z",
    dismissedIds,
    items: [
      { id: "org/a", title: "org/a", url: "https://huggingface.co/org/a", publishedAt: null, author: null, },
      { id: "org/b", title: "org/b", url: "https://huggingface.co/org/b", publishedAt: null, author: null, },
      { id: "org/c", title: "org/c", url: "https://huggingface.co/org/c", publishedAt: null, author: null, },
    ],
  };
}

beforeEach(() => {
  calls = [];
  toasts = [];
  handler = async () => Response.json({},);
  g.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  g.showToast = (type, message,) => {
    toasts.push({ type: type as string, message: message as string, },);
  };
},);

afterEach(() => {
  g.apiFetch = originalFetch;
  g.showToast = originalToast;
},);

test("visibleNewsItems hides dismissed ids and keeps the rendered cap", () => {
  const state = freshState();
  const f = family(["org/a",],);

  expect(state.visibleNewsItems(f,).map((item,) => item.id),).toEqual(["org/b", "org/c",],);
  expect(state.dismissedNewsItems(f,).map((item,) => item.id),).toEqual(["org/a",],);
});

test("visibleNewsItems tolerates families without dismissedIds", () => {
  const state = freshState();
  const legacy = { ...family(), dismissedIds: undefined, } as unknown as NewsFamily;

  expect(state.visibleNewsItems(legacy,),).toHaveLength(3,);
  expect(state.dismissedNewsItems(legacy,),).toEqual([],);
});

test("triageNewsItem POSTs the decision and records the id on every family", async () => {
  handler = async () => Response.json({ itemId: "org/a", dismissed: true, },);
  const state = freshState();
  state.modelNews = [family(), { ...family(), family: "llama.cpp", },];

  await newsState.triageNewsItem!.call(state, "org/a", true,);

  expect(calls[0]?.url,).toBe(`${NEWS_URL}/triage`,);
  expect(calls[0]?.opts?.method,).toBe("POST",);
  expect(calls[0]?.opts?.headers,).toEqual({ "Content-Type": "application/json", Accept: "application/json", },);
  expect(JSON.parse(calls[0]?.opts?.body as string,),).toEqual({ itemId: "org/a", dismissed: true, },);
  expect(state.modelNews.map((f,) => f.dismissedIds),).toEqual([["org/a",], ["org/a",],],);
  expect(state.triageBusyId,).toBe("",);
});

test("triageNewsItem with dismissed=false removes the id from every family", async () => {
  handler = async () => Response.json({ itemId: "org/a", dismissed: false, },);
  const state = freshState();
  state.modelNews = [family(["org/a", "org/b",],),];

  await newsState.triageNewsItem!.call(state, "org/a", false,);

  expect(state.modelNews[0]?.dismissedIds,).toEqual(["org/b",],);
});

test("triageNewsItem ignores a second click while a request is in flight", async () => {
  let release: (() => void) | undefined;
  handler = () =>
    new Promise<Response>((resolve,) => {
      release = () => resolve(Response.json({ itemId: "org/a", dismissed: true, },),);
    },);

  const state = freshState();
  state.modelNews = [family(),];

  const first = newsState.triageNewsItem!.call(state, "org/a", true,);
  expect(state.triageBusyId,).toBe("org/a",);
  await newsState.triageNewsItem!.call(state, "org/b", true,);
  expect(calls.length,).toBe(1,);
  release?.();
  await first;
  expect(state.triageBusyId,).toBe("",);
});

test("triageNewsItem reports a failure without mutating dismissed ids", async () => {
  handler = async () => {
    throw new Error("offline",);
  };

  const state = freshState();
  state.modelNews = [family(["org/b",],),];

  await newsState.triageNewsItem!.call(state, "org/a", true,);

  expect(state.modelNews[0]?.dismissedIds,).toEqual(["org/b",],);
  expect(toasts,).toEqual([{ type: "error", message: t("admin.modelsPanel.triageFailed",), },],);
  expect(state.triageBusyId,).toBe("",);
});

test("triageNewsItem surfaces a malformed body as a failure", async () => {
  handler = async () => new Response("not json", { status: 200, },);
  const state = freshState();
  state.modelNews = [family(),];

  await newsState.triageNewsItem!.call(state, "org/a", true,);

  expect(state.modelNews[0]?.dismissedIds,).toEqual([],);
  expect(toasts[0]?.type,).toBe("error",);
});

test("checkModelWeightChange encodes the model id and stores the boolean result", async () => {
  handler = async () => Response.json({ modelId: "org/a", weightChange: true, },);
  const state = freshState();

  await newsState.checkModelWeightChange!.call(state, "org/a",);

  expect(calls[0]?.url,).toBe(`${NEWS_URL}/weight-change/org%2Fa`,);
  expect(calls[0]?.opts?.method,).toBeUndefined();
  expect(state.weightChangeStatus["org/a"],).toBe("changed",);
  expect(state.weightChangeLabel("changed",),).toBe(t("admin.modelsPanel.weightsChanged",),);
});

test("checkModelWeightChange records unchanged and failure states", async () => {
  handler = async () => Response.json({ modelId: "org/a", weightChange: false, },);
  const state = freshState();

  await newsState.checkModelWeightChange!.call(state, "org/a",);
  expect(state.weightChangeStatus["org/a"],).toBe("unchanged",);

  handler = async () => {
    throw new Error("offline",);
  };

  await newsState.checkModelWeightChange!.call(state, "org/b",);
  expect(state.weightChangeStatus["org/b"],).toBe("error",);
  expect(state.weightChangeLabel("error",),).toBe(t("admin.modelsPanel.weightsCheckFailed",),);
});

test("checkModelWeightChange ignores a repeated check while one is running", async () => {
  let release: (() => void) | undefined;
  handler = () =>
    new Promise<Response>((resolve,) => {
      release = () => resolve(Response.json({ modelId: "org/a", weightChange: true, },),);
    },);

  const state = freshState();

  const first = newsState.checkModelWeightChange!.call(state, "org/a",);
  expect(state.weightChangeStatus["org/a"],).toBe("checking",);
  await newsState.checkModelWeightChange!.call(state, "org/a",);
  expect(calls.length,).toBe(1,);
  release?.();
  await first;
  expect(state.weightChangeStatus["org/a"],).toBe("changed",);
});

test("weightChangeLabel returns an empty label for unknown states", () => {
  const state = freshState();

  expect(state.weightChangeLabel("",),).toBe("",);
  expect(state.weightChangeLabel("checking",),).toBe(t("admin.modelsPanel.weightsChecking",),);
  expect(state.weightChangeLabel("unchanged",),).toBe(t("admin.modelsPanel.weightsUnchanged",),);
});
