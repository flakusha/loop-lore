// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "../i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../../tests/test-types";
import { t, } from "../i18n";
import { rankingState, } from "./ranking";
import type { ModelsState, } from "./types";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock; showToast?: (...args: unknown[]) => void };
const originalFetch = g.apiFetch;
const originalToast = g.showToast;

const OVERRIDES_URL = "/api/v1/admin/model-rankings/overrides";

let calls: { url: string; opts?: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

function freshState(): ModelsState {
  return { ...rankingState, } as unknown as ModelsState;
}

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  g.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  g.showToast = () => {};
},);

afterEach(() => {
  g.apiFetch = originalFetch;
  g.showToast = originalToast;
},);

const DOCUMENT = {
  overrides: { "gpt-x": { disabled: true, }, },
  sources: [{ name: "lmarena", authority: "public", description: "Arena elo", },],
};

test("loadRankingOverrides pretty-prints the document and lists its sources", async () => {
  handler = async () => Response.json(DOCUMENT,);
  const state = freshState();
  state.rankingOverridesError = "stale";

  await rankingState.loadRankingOverrides!.call(state,);

  expect(calls[0]?.url,).toBe(OVERRIDES_URL,);
  expect(JSON.parse(state.rankingOverridesJson,),).toEqual(DOCUMENT.overrides,);
  expect(state.rankingOverridesJson,).toContain("\n",);
  expect(state.rankingSources.map((source,) => source.name),).toEqual(["lmarena",],);
  expect(state.rankingOverridesError,).toBe("",);
});

test("loadRankingOverrides tolerates a document without sources", async () => {
  handler = async () => Response.json({ overrides: {}, },);
  const state = freshState();
  state.rankingSources = DOCUMENT.sources;

  await rankingState.loadRankingOverrides!.call(state,);

  expect(state.rankingSources,).toEqual([],);
});

test("loadRankingOverrides reports the status of a failed load and keeps the draft", async () => {
  handler = async () => new Response("unavailable", { status: 503, },);
  const state = freshState();
  state.rankingOverridesJson = '{"keep":true}';

  await rankingState.loadRankingOverrides!.call(state,);

  expect(state.rankingOverridesJson,).toBe('{"keep":true}',);
  expect(state.rankingOverridesError,).toBe(t("admin.modelsPanel.loadFailedStatus", { status: 503, },),);
});

test("loadRankingOverrides surfaces a malformed body as an error", async () => {
  handler = async () => new Response("not json", { status: 200, },);
  const state = freshState();

  await rankingState.loadRankingOverrides!.call(state,);

  expect(state.rankingOverridesError,).toBe(t("admin.modelsPanel.loadFailed",),);
});

test("loadRankingOverrides surfaces a thrown request as the localized fallback", async () => {
  handler = async () => {
    throw new Error("offline",);
  };

  const state = freshState();

  await rankingState.loadRankingOverrides!.call(state,);

  expect(state.rankingOverridesError,).toBe(t("admin.modelsPanel.loadFailed",),);
});

test("saveRankingOverrides rejects an invalid draft without sending it", async () => {
  const state = freshState();
  state.rankingOverridesJson = "{not json";

  await rankingState.saveRankingOverrides!.call(state,);

  expect(calls.length,).toBe(0,);
  expect(state.rankingOverridesError,).not.toBe("",);
});

test("saveRankingOverrides PUTs the parsed draft and adopts the server's pretty copy", async () => {
  handler = async () => Response.json(DOCUMENT,);
  const state = freshState();
  state.rankingOverridesJson = '{"gpt-x":{"disabled":true}}';
  state.rankingOverridesError = "stale";

  await rankingState.saveRankingOverrides!.call(state,);

  expect(calls[0]?.url,).toBe(OVERRIDES_URL,);
  expect(calls[0]?.opts?.method,).toBe("PUT",);
  expect(calls[0]?.opts?.body,).toBe(JSON.stringify(DOCUMENT.overrides,),);
  expect(JSON.parse(state.rankingOverridesJson,),).toEqual(DOCUMENT.overrides,);
  expect(state.rankingOverridesJson,).toContain("\n",);
  expect(state.rankingOverridesError,).toBe("",);
});

test("saveRankingOverrides shows the server's reason, or a localized fallback when it carries none", async () => {
  const state = freshState();
  state.rankingOverridesJson = "{}";

  handler = async () =>
    Promise.reject(Object.assign(new Error("HTTP 400",), { status: 400, body: { error: "unknown source", }, },),);

  await rankingState.saveRankingOverrides!.call(state,);
  expect(state.rankingOverridesError,).toBe("unknown source",);

  handler = async () => Promise.reject(Object.assign(new Error("HTTP 500",), { status: 500, body: {}, },),);
  await rankingState.saveRankingOverrides!.call(state,);
  expect(state.rankingOverridesError,).toBe("Failed to save",);
});

test("saveRankingOverrides reports invalid JSON with a localized error", async () => {
  const state = freshState();
  state.rankingOverridesJson = "{not json";

  await rankingState.saveRankingOverrides!.call(state,);

  expect(state.rankingOverridesError,).toBe("Invalid input",);
  expect(calls,).toHaveLength(0,);
});
