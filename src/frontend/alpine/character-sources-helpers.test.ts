// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// character-sources-helpers.ts uses the ambient apiFetch/showToast globals,
// stubbed here per test and restored in afterEach like character-sources.test.
import "./i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import {
  bodyRecord,
  bodyRecordFrom,
  errCode,
  errData,
  importSourceItem,
  isDisabledHealth,
  loadSourceActors,
  loadSourceProviders,
  numField,
} from "./character-sources-helpers";
import type {
  CharacterSourceActor,
  CharacterSourceItem,
  CharacterSourceProvider,
  CharacterSourcesState,
} from "./character-sources-helpers";

type ApiFetchMock = (url: string, opts?: RequestInit,) => Promise<Response>;
const g = globalThis as unknown as {
  apiFetch?: ApiFetchMock;
  showToast?: (type: string, message: string,) => void;
};

const originalApiFetch = g.apiFetch;
const originalShowToast = g.showToast;

let handler: ApiFetchMock = async () => Response.json({},);

beforeEach(() => {
  handler = async () => Response.json({},);
  g.apiFetch = async (url: string, opts?: RequestInit,) => handler(url, opts,);
  g.showToast = () => {};
},);

afterEach(() => {
  g.apiFetch = originalApiFetch;
  g.showToast = originalShowToast;
},);

describe("health and body helpers", () => {
  test("isDisabledHealth covers blocked and needs_key only", () => {
    expect(isDisabledHealth("blocked",),).toBe(true,);
    expect(isDisabledHealth("needs_key",),).toBe(true,);
    expect(isDisabledHealth("ok",),).toBe(false,);
    expect(isDisabledHealth("rate_limited",),).toBe(false,);
  });

  test("numField reads finite numbers only", () => {
    expect(numField({ a: 3, }, "a",),).toBe(3,);
    expect(numField({ a: "3", }, "a",),).toBeUndefined();
    expect(numField({}, "a",),).toBeUndefined();
  });

  test("errData/errCode unwrap the house error envelope", () => {
    const body = { code: "top", data: { code: "nested", retryAfterMs: 5, }, };
    expect(errData(body,),).toEqual({ code: "nested", retryAfterMs: 5, },);
    expect(errCode(body,),).toBe("nested",);
    expect(errCode({ code: "top", },),).toBe("top",);
    expect(errCode({},),).toBeUndefined();
    expect(errData({ data: 42, },),).toEqual({},);
  });

  test("bodyRecord parses JSON and falls back to {}", async () => {
    const ok = new Response(JSON.stringify({ x: 1, },),);
    expect(await bodyRecord(ok,),).toEqual({ x: 1, },);
    const bad = new Response("nope",);
    expect(await bodyRecord(bad,),).toEqual({},);
  });
});

describe("loadSourceProviders", () => {
  test("picks the first enabled provider", async () => {
    handler = async () =>
      Response.json([
        { id: "blocked-src", label: "BlockedSrc", health: "blocked", },
        { id: "chub", label: "Chub", health: "ok", },
      ],);

    const state = { providers: [] as CharacterSourceProvider[], providerId: "", error: false, };
    await loadSourceProviders(state,);
    expect(state.providers.map((p,) => p.id),).toEqual(["blocked-src", "chub",],);
    expect(state.providerId,).toBe("chub",);
    expect(state.error,).toBe(false,);
  });
});

describe("loadSourceActors", () => {
  test("loads the picker list and selects the first actor", async () => {
    handler = async () => Response.json({ data: [{ id: "a1", name: "A1", }, { bad: true, },], },);
    const state = { actorsList: [] as CharacterSourceActor[], selectedActorId: "", };
    await loadSourceActors(state,);
    expect(state.actorsList,).toEqual([{ id: "a1", display_name: undefined, name: "A1", },],);
    expect(state.selectedActorId,).toBe("a1",);
  });
});

function itemState(): { state: CharacterSourcesState; item: CharacterSourceItem } {
  const state = {
    kind: "characters",
    actorsList: [],
    selectedActorId: "a1",
    providers: [],
    providerId: "chub",
    q: "",
    tags: "",
    excludeTags: "",
    nsfw: false,
    sort: "",
    page: 1,
    pageSize: 24,
    total: 0,
    items: [],
    loading: false,
    error: false,
    blocked: false,
    hasSearched: false,
    rateLimitSeconds: 0,
    startRateLimit: () => {},
  } as unknown as CharacterSourcesState;

  const item: CharacterSourceItem = {
    provider: "chub",
    remoteId: "someone/card",
    name: "Card",
    tags: [],
    nsfw: false,
    importState: "",
  };

  return { state, item, };
}

describe("importSourceItem", () => {
  test("201 marks the item imported", async () => {
    handler = async () => Response.json({ id: "new-actor", }, { status: 201, },);
    const { state, item, } = itemState();
    await importSourceItem(state, item,);
    expect(item.importState,).toBe("imported",);
  });

  test("409 marks the item already_imported", async () => {
    handler = async () =>
      Promise.reject(Object.assign(new Error("HTTP 409",), {
        status: 409,
        body: { data: { code: "already_imported", }, },
      },),);

    const { state, item, } = itemState();
    await importSourceItem(state, item,);
    expect(item.importState,).toBe("already_imported",);
  });
});

describe("bodyRecordFrom", () => {
  test("normalizes string/object/other values", () => {
    expect(bodyRecordFrom('{"a":1}',),).toEqual({ a: 1, },);
    expect(bodyRecordFrom({ a: 1, },),).toEqual({ a: 1, },);
    expect(bodyRecordFrom("nope",),).toEqual({},);
    expect(bodyRecordFrom(null,),).toEqual({},);
  });
});
