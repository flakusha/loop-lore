// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// character-sources.ts uses the ambient apiFetch/showToast globals (no htmx
// import), stubbed here per test and restored in afterEach like omni-search.
import "./i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { CharacterSourceItem, CharacterSourcesState, } from "./character-sources";
import "./character-sources";

type ApiFetchMock = (url: string, opts?: RequestInit,) => Promise<Response>;
const g = globalThis as unknown as {
  apiFetch?: ApiFetchMock;
  characterSources?: () => CharacterSourcesState;
  showToast?: (type: string, message: string,) => void;
};

const originalApiFetch = g.apiFetch;
const originalShowToast = g.showToast;

let calls: { url: string; opts?: RequestInit }[] = [];
let events: string[] = [];
let toasts: string[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

function fresh(): CharacterSourcesState {
  return g.characterSources!();
}

const onImported = (): void => {
  events.push("character:imported",);
};

beforeEach(() => {
  calls = [];
  events = [];
  toasts = [];
  handler = async () => Response.json({},);
  g.apiFetch = async (url: string, opts?: RequestInit,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };

  g.showToast = (type: string, message: string,) => {
    toasts.push(`${type}:${message}`,);
  };

  globalThis.addEventListener("character:imported", onImported,);
  globalThis.document?.addEventListener("character:imported", onImported,);
},);

afterEach(() => {
  g.apiFetch = originalApiFetch;
  g.showToast = originalShowToast;
  globalThis.removeEventListener("character:imported", onImported,);
  globalThis.document?.removeEventListener("character:imported", onImported,);
},);

const providersBody = () =>
  Response.json([
    { id: "blocked-src", label: "BlockedSrc", health: "blocked", },
    { id: "chub", label: "Chub", health: "ok", },
  ],);

const item = (over: Partial<CharacterSourceItem> = {},): CharacterSourceItem => ({
  provider: "chub",
  remoteId: "r1",
  name: "Ada Lovelace",
  creator: "someone",
  tags: ["fantasy",],
  nsfw: false,
  downloads: 42,
  ...over,
});

function route(
  opts: { searchStatus?: number; searchBody?: unknown; importStatus?: number; importBody?: unknown },
): ApiFetchMock {
  return async (url: string,) => {
    if (url === "/api/v1/character-sources") { return providersBody(); }
    if (url.includes("/search?",)) {
      const status = opts.searchStatus ?? 200;
      const body = opts.searchBody ?? { items: [item(),], total: 1, page: 1, };
      if (status >= 400) { throw Object.assign(new Error(`HTTP ${status}`,), { status, body, },); }
      return Response.json(body, { status, },);
    }

    if (url === "/api/v1/actors/import-remote") {
      const status = opts.importStatus ?? 201;
      const body = opts.importBody ?? { id: "actor-1", name: "Ada Lovelace", };
      if (status >= 400) { throw Object.assign(new Error(`HTTP ${status}`,), { status, body, },); }
      return Response.json(body, { status, },);
    }

    throw Object.assign(new Error("HTTP 404",), { status: 404, body: {}, },);
  };
}

describe("characterSources providers + search", () => {
  test("init picks the first enabled provider and renders items", async () => {
    handler = route({},);
    const s = fresh();
    await s.init();
    expect(s.providerId,).toBe("chub",);
    expect(s.providerDisabled("blocked-src",),).toBe(true,);
    expect(s.providerDisabled("chub",),).toBe(false,);
    expect(s.items,).toHaveLength(1,);
    expect(s.items[0]!.name,).toBe("Ada Lovelace",);
    expect(s.total,).toBe(1,);
    expect(s.hasSearched,).toBe(true,);
    expect(s.initials(s.items[0]!,),).toBe("AL",);
    expect(s.downloadsLabel(s.items[0]!,),).toBe("42 downloads",);
    s.avatarError(s.items[0]!,);
    expect(s.items[0]!.avatarBroken,).toBe(true,);
    const searchUrl = calls.map((c,) => c.url).find((u,) => u.includes("/search?",))!;
    expect(searchUrl,).toContain("/api/v1/character-sources/chub/search?",);
    expect(searchUrl,).toContain("pageSize=24",);
  });

  test("all providers blocked: no search is issued", async () => {
    handler = async (url: string,) =>
      url === "/api/v1/character-sources"
        ? Response.json([{ id: "b", label: "B", health: "blocked", },],)
        : Response.json({ items: [], total: 0, },);

    const s = fresh();
    await s.init();
    expect(s.selectedProviderDisabled(),).toBe(true,);
    expect(calls.some((c,) => c.url.includes("/search?",)),).toBe(false,);
  });

  test("nextPage requests the next page", async () => {
    handler = route({ searchBody: { items: [item(),], total: 50, page: 1, }, },);
    const s = fresh();
    await s.init();
    expect(s.canNext(),).toBe(true,);
    handler = route({ searchBody: { items: [item({ remoteId: "r2", },),], total: 50, page: 2, }, },);
    await s.nextPage();
    expect(s.page,).toBe(2,);
    const urls = calls.map((c,) => c.url);
    expect(urls.some((u,) => u.includes("page=2",)),).toBe(true,);
    expect(s.items[0]!.remoteId,).toBe("r2",);
  });

  test("503 on search shows the blocked state", async () => {
    handler = route({
      searchStatus: 503,
      searchBody: { message: "down", code: "SERVICE_UNAVAILABLE", data: { code: "source_blocked", }, },
    },);

    const s = fresh();
    await s.init();
    expect(s.blocked,).toBe(true,);
    expect(s.items,).toEqual([],);
  });

  test("429 on search shows retry state and blocks further search", async () => {
    handler = route({
      searchStatus: 429,
      searchBody: {
        message: "slow down",
        code: "TOO_MANY_REQUESTS",
        data: { code: "rate_limited", retryAfterMs: 5000, },
      },
    },);

    const s = fresh();
    await s.init();
    expect(s.rateLimitSeconds,).toBe(5,);
    const before = calls.length;
    await s.search();
    expect(calls.length,).toBe(before,);
  });

  test("search items with avatarUrl get the thumbnail proxy path", async () => {
    handler = route({
      searchBody: {
        items: [item({
          avatarUrl: "https://avatars.example/creator/uuid-1/avatar.webp",
          remoteId: "creator/uuid-1",
        },),],
        total: 1,
        page: 1,
      },
    },);

    const s = fresh();
    await s.init();
    expect(s.items[0]!.thumbUrl,).toBe("/api/v1/character-sources/chub/thumbnail/creator/uuid-1",);
  });

  test("search items without avatarUrl leave thumbUrl undefined", async () => {
    handler = route({},);
    const s = fresh();
    await s.init();
    expect(s.items[0]!.thumbUrl,).toBeUndefined();
  });
});

describe("characterSources import", () => {
  test("201 marks imported and fires character:imported", async () => {
    handler = route({ importStatus: 201, },);
    const s = fresh();
    await s.init();
    await s.importItem(s.items[0]!,);
    expect(s.items[0]!.importState,).toBe("imported",);
    expect(events,).toEqual(["character:imported",],);
    const post = calls.find((c,) => c.url === "/api/v1/actors/import-remote")!;
    expect(post.opts?.method,).toBe("POST",);
    expect(JSON.parse(String(post.opts?.body,),),).toEqual({ provider: "chub", remoteId: "r1", },);
  });

  test("409 marks the card already-imported without firing the event", async () => {
    handler = route({
      importStatus: 409,
      importBody: { message: "dup", code: "CONFLICT", data: { code: "already_imported", actorId: "a9", }, },
    },);

    const s = fresh();
    await s.init();
    await s.importItem(s.items[0]!,);
    expect(s.items[0]!.importState,).toBe("already_imported",);
    expect(events,).toEqual([],);
  });

  test("429 on import shows retry state and re-enables the card", async () => {
    handler = route({
      importStatus: 429,
      importBody: {
        message: "slow down",
        code: "TOO_MANY_REQUESTS",
        data: { code: "rate_limited", retryAfterMs: 3000, },
      },
    },);

    const s = fresh();
    await s.init();
    await s.importItem(s.items[0]!,);
    expect(s.items[0]!.importState,).toBe("",);
    expect(s.rateLimitSeconds,).toBe(3,);
    const before = calls.length;
    await s.importItem(s.items[0]!,);
    expect(calls.length,).toBe(before,);
  });
});

describe("characterSources lorebooks kind", () => {
  function lorebookRoute(): ApiFetchMock {
    return async (url: string,) => {
      if (url === "/api/v1/actors") {
        return Response.json({ data: [{ id: "actor-9", display_name: "Ada", },], },);
      }

      if (url === "/api/v1/character-sources") { return providersBody(); }
      if (url.includes("/lorebook-search?",)) {
        return Response.json({
          items: [item({ remoteId: "creator/kingdom-lore", name: "Kingdom Lore", },),],
          total: 1,
          page: 1,
        },);
      }

      if (url === "/api/v1/actors/actor-9/import-lorebook") {
        return Response.json({ imported: 2, warnings: [], }, { status: 201, },);
      }

      throw Object.assign(new Error("HTTP 404",), { status: 404, body: {}, },);
    };
  }

  test("init loads owned actors and defaults selection to first", async () => {
    handler = lorebookRoute();
    const s = fresh();
    expect(s.kind,).toBe("characters",);
    await s.init();
    expect(s.actorsList.map((a,) => a.id),).toEqual(["actor-9",],);
    expect(s.selectedActorId,).toBe("actor-9",);
  });

  test("lorebooks kind search hits lorebook-search and import posts to import-lorebook", async () => {
    handler = lorebookRoute();
    const s = fresh();
    await s.init();
    s.kind = "lorebooks";
    s.onKindChange();
    // onKindChange fires search without awaiting; flush microtasks
    await Promise.resolve();
    await Promise.resolve();
    await s.search();
    expect(calls.some((c,) => c.url.includes("/character-sources/chub/lorebook-search?",)),).toBe(true,);
    expect(s.items[0]!.remoteId,).toBe("creator/kingdom-lore",);
    await s.importItem(s.items[0]!,);
    expect(s.items[0]!.importState,).toBe("imported",);
    const post = calls.find((c,) => c.url === "/api/v1/actors/actor-9/import-lorebook")!;
    expect(post,).toBeDefined();
    expect(JSON.parse(String(post.opts?.body,),),).toEqual({ provider: "chub", remoteId: "creator/kingdom-lore", },);
    expect(events,).toContain("character:imported",);
  });
});
