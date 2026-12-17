// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/characters/sources/chub.test.ts
//
// Fixture tests for ChubSource: stubbed fetchImpl + fake-clock limiter.
// No live network.

import { describe, expect, it, } from "bun:test";
import { ChubSource, } from "./chub";
import { ProviderRateLimiter, SourceBlockedError, SourceRateLimitedError, } from "./rate-limiter";

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,];
const PNG_BYTES = Buffer.concat([Buffer.from(PNG_MAGIC,), Buffer.from("fake-card",),],);

interface Harness {
  calls: { url: string; headers: Headers }[];
  sleeps: number[];
  limiter: ProviderRateLimiter;
  fetchImpl: typeof fetch;
  advance: (ms: number,) => void;
}

function harness(handler: (url: string, index: number,) => Response,): Harness {
  let now = 0;
  const sleeps: number[] = [];
  const calls: Harness["calls"] = [];
  const limiter = new ProviderRateLimiter({
    now: () => now,
    sleep: async (ms,) => {
      sleeps.push(ms,);
      now += ms;
    },
    random: () => 0,
  },);

  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit,) => {
    calls.push({ url: String(input,), headers: new Headers(init?.headers,), },);
    return handler(String(input,), calls.length - 1,);
  }) as typeof fetch;

  return {
    calls,
    sleeps,
    limiter,
    fetchImpl,
    advance: (ms,) => {
      now += ms;
    },
  };
}

function searchResponse(nodes: unknown[], count?: number,): Response {
  return new Response(JSON.stringify({ data: { count: count ?? nodes.length, nodes, }, },), {
    status: 200,
    headers: { "content-type": "application/json", },
  },);
}

const ALICE = {
  fullPath: "creator-a/uuid-1",
  name: "Alice",
  creator: { name: "Creator A", },
  description: "x".repeat(600,),
  topics: ["fantasy", "magic",],
  nsfw: true,
  download_count: 123,
  updated_at: "2026-01-02T03:04:05.000Z",
};

describe("ChubSource.search", () => {
  it("normalises nodes and builds params (pageSize clamps to 48, topics joined)", async () => {
    const h = harness(() =>
      searchResponse([ALICE, {
        fullPath: "creator-b/uuid-2",
        name: "Bob Char",
        username: "bob",
        created_at: "2025-06-07T08:09:10.000Z",
      },], 42,)
    );

    const source = new ChubSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    const page = await source.search({
      q: "alice",
      page: 2,
      pageSize: 999,
      nsfw: true,
      tags: ["fantasy", "magic",],
      excludeTags: ["gore",],
      sort: "downloads",
    },);

    expect(page.total,).toBe(42,);
    expect(page.page,).toBe(2,);
    expect(page.pageSize,).toBe(48,);
    expect(page.items,).toEqual([{
      provider: "chub",
      remoteId: "creator-a/uuid-1",
      name: "Alice",
      creator: "Creator A",
      description: "x".repeat(500,),
      tags: ["fantasy", "magic",],
      nsfw: true,
      avatarUrl: "https://avatars.charhub.io/avatars/creator-a/uuid-1/avatar.webp",
      downloads: 123,
      updatedAt: "2026-01-02T03:04:05.000Z",
    }, {
      provider: "chub",
      remoteId: "creator-b/uuid-2",
      name: "Bob Char",
      creator: "bob",
      description: undefined,
      tags: [],
      nsfw: false,
      avatarUrl: "https://avatars.charhub.io/avatars/creator-b/uuid-2/avatar.webp",
      downloads: undefined,
      updatedAt: "2025-06-07T08:09:10.000Z",
    },],);

    const params = new URL(h.calls[0]!.url,).searchParams;
    expect(h.calls[0]!.url.startsWith("https://api.chub.ai/search?",),).toBe(true,);
    expect(params.get("search",),).toBe("alice",);
    expect(params.get("first",),).toBe("48",);
    expect(params.get("page",),).toBe("2",);
    expect(params.get("namespace",),).toBe("characters",);
    expect(params.get("nsfw",),).toBe("true",);
    expect(params.get("nsfl",),).toBe("true",);
    expect(params.get("nsfw_only",),).toBe("false",);
    expect(params.get("chub",),).toBe("true",);
    expect(params.get("count",),).toBe("true",);
    expect(params.get("include_forks",),).toBe("true",);
    expect(params.get("venus",),).toBe("false",);
    expect(params.get("min_tokens",),).toBe("50",);
    expect(params.get("topics",),).toBe("fantasy,magic",);
    expect(params.get("excludetopics",),).toBe("gore",);
    expect(params.get("sort",),).toBe("downloads",);
    expect(h.calls[0]!.headers.get("samwise",),).toBeNull();
  });

  it("defaults: page 1, first 24, sfw, no sort/topics params", async () => {
    const h = harness(() => searchResponse([], 0,));
    const source = new ChubSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    const page = await source.search({},);

    expect(page.page,).toBe(1,);
    expect(page.pageSize,).toBe(24,);
    const params = new URL(h.calls[0]!.url,).searchParams;
    expect(params.get("first",),).toBe("24",);
    expect(params.get("nsfw",),).toBe("false",);
    expect(params.get("nsfl",),).toBe("false",);
    expect(params.get("sort",),).toBeNull();
    expect(params.get("topics",),).toBeNull();
    expect(params.get("excludetopics",),).toBeNull();
  });

  it("serves a repeated identical query from the limiter cache", async () => {
    const h = harness(() => searchResponse([ALICE,], 1,));
    const source = new ChubSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    const first = await source.search({ q: "alice", },);
    const second = await source.search({ q: "alice", },);

    expect(h.calls.length,).toBe(1,);
    expect(second,).toEqual(first,);
  });

  it("sends samwise key on search only; 401 flips health to needs_key until next success", async () => {
    const h = harness((_url, index,) =>
      index === 0
        ? new Response(null, { status: 401, },)
        : searchResponse([ALICE,], 1,)
    );

    const source = new ChubSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, apiKey: "secret-key", },);

    expect(source.health(),).toBe("ok",);
    let caught: unknown;
    try {
      await source.search({ q: "alice", },);
    } catch (error) {
      caught = error;
    }

    expect((caught as { status?: number }).status,).toBe(401,);
    expect(source.health(),).toBe("needs_key",);
    expect(h.calls[0]!.headers.get("samwise",),).toBe("secret-key",);

    await source.search({ q: "alice", },);
    h.advance(60_000,);
    expect(source.health(),).toBe("ok",);
  });

  it("propagates 429 status so the limiter retries then circuit-breaks", async () => {
    const h = harness(() => new Response(null, { status: 429, headers: { "retry-after": "2", }, },));
    const source = new ChubSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    await expect(source.search({ q: "alice", },),).rejects.toBeInstanceOf(SourceRateLimitedError,);
    expect(h.calls.length,).toBe(3,);
    expect(h.sleeps,).toContain(2000,);
    expect(source.health(),).toBe("rate_limited",);
  });

  it("maps 403 to blocked health via the limiter", async () => {
    const h = harness(() => new Response(null, { status: 403, },));
    const source = new ChubSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    await expect(source.search({ q: "alice", },),).rejects.toBeInstanceOf(SourceBlockedError,);
    expect(h.calls.length,).toBe(1,);
    expect(source.health(),).toBe("blocked",);
  });
});

describe("ChubSource.download", () => {
  it("returns PNG bytes from the pinned avatar host without the api key", async () => {
    const h = harness(() => new Response(new Uint8Array(PNG_BYTES,), { status: 200, },));
    const source = new ChubSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, apiKey: "secret-key", },);

    const bytes = await source.download("creator-a/uuid-1",);

    expect(Buffer.compare(bytes, PNG_BYTES,),).toBe(0,);
    expect(h.calls[0]!.url,).toBe("https://avatars.charhub.io/avatars/creator-a/uuid-1/chara_card_v2.png",);
    expect(h.calls[0]!.headers.get("samwise",),).toBeNull();
  });

  it("rejects malformed remoteIds before any fetch", async () => {
    const h = harness(() => new Response(new Uint8Array(PNG_BYTES,), { status: 200, },));
    const source = new ChubSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    for (const bad of ["", "onlyone", "a/b/c", "/a/b", "a/", "a//b", "../b", "a/..", "./b", "a\\b/c",]) {
      await expect(source.download(bad,),).rejects.toThrow(/invalid chub remoteId/,);
    }

    expect(h.calls.length,).toBe(0,);
  });

  it("rejects non-PNG payloads", async () => {
    const h = harness(() => new Response("not a png card at all", { status: 200, },));
    const source = new ChubSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    await expect(source.download("creator-a/uuid-1",),).rejects.toThrow(/not a PNG/,);
  });

  it("aborts bodies over the 16 MB cap", async () => {
    const oversize = Buffer.alloc(16 * 1024 * 1024 + 1,);
    Buffer.from(PNG_MAGIC,).copy(oversize,);
    const h = harness(() => new Response(new Uint8Array(oversize,), { status: 200, },));
    const source = new ChubSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    await expect(source.download("creator-a/uuid-1",),).rejects.toThrow(/exceeds 16777216 bytes/,);
  });
});

describe("ChubSource.avatarUrl", () => {
  it("builds the avatar URL for a valid creator/uuid id", () => {
    const source = new ChubSource();
    expect(source.avatarUrl("creator-a/uuid-1",),).toBe(
      "https://avatars.charhub.io/avatars/creator-a/uuid-1/avatar.webp",
    );
  });

  it("returns undefined for malformed remoteIds", () => {
    const source = new ChubSource();
    for (const bad of ["../x", "a", "a/b/c",]) {
      expect(source.avatarUrl(bad,),).toBeUndefined();
    }
  });
});

describe("ChubSource.searchLorebooks", () => {
  it("normalises lorebook nodes, stripping lorebooks/ prefixes", async () => {
    const h = harness(() =>
      searchResponse([{
        fullpath: "alice/lorebooks/kingdom-lore",
        name: "Kingdom Lore",
        topics: ["fantasy",],
        nsfw: false,
      }, {
        path: "lorebooks/bob/forest-lore",
        name: "Forest Lore",
        username: "bob",
      }, {
        fullpath: "only-one-segment",
        name: "Skipped",
      },], 3,)
    );

    const source = new ChubSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);
    const page = await source.searchLorebooks({ q: "lore", },);
    expect(page.total,).toBe(3,);
    expect(page.items,).toEqual([{
      provider: "chub",
      remoteId: "alice/kingdom-lore",
      name: "Kingdom Lore",
      creator: "alice",
      description: undefined,
      tags: ["fantasy",],
      nsfw: false,
    }, {
      provider: "chub",
      remoteId: "bob/forest-lore",
      name: "Forest Lore",
      creator: "bob",
      description: undefined,
      tags: [],
      nsfw: false,
    },],);

    const params = new URL(h.calls[0]!.url,).searchParams;
    expect(params.get("namespace",),).toBe("lorebooks",);
    expect(params.get("nsfw",),).toBe("false",);
    expect(params.get("search",),).toBe("lore",);
  });
});

describe("ChubSource.downloadLorebook", () => {
  it("maps object-keyed entries sorted by numeric key", async () => {
    const payload = {
      name: "Kingdom Lore",
      description: "A lorebook",
      entries: {
        "1": {
          key: ["forest",],
          content: "A forest.",
          name: "Forest",
          comment: "second",
          enabled: false,
          selective: true,
          constant: true,
          caseSensitive: true,
          order: 9,
          priority: 3,
          id: 42,
          position: "after_char",
          extensions: { use_regex: true, },
          secondary_keys: [["a", "b",],],
        },
        "0": {
          keys: "kingdom",
          content: "A kingdom.",
          position: 0,
        },
      },
    };

    const h = harness(() =>
      new Response(JSON.stringify(payload,), { status: 200, headers: { "content-type": "application/json", }, },)
    );

    const source = new ChubSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);
    const data = await source.downloadLorebook("alice/kingdom-lore",);
    expect(h.calls[0]!.url,).toBe("https://api.chub.ai/api/lorebooks/alice/kingdom-lore?full=true",);
    expect(data.name,).toBe("Kingdom Lore",);
    expect(data.description,).toBe("A lorebook",);
    expect(data.entries,).toHaveLength(2,);
    expect(data.entries[0],).toEqual({
      keys: ["kingdom",],
      content: "A kingdom.",
      name: "",
      enabled: true,
      selective: false,
      constant: false,
      case_sensitive: false,
      insertion_order: 0,
      priority: 10,
      id: 0,
      position: "before_char",
      use_regex: false,
    },);

    expect(data.entries[1],).toEqual({
      keys: ["forest",],
      content: "A forest.",
      comment: "second",
      name: "Forest",
      enabled: false,
      selective: true,
      constant: true,
      case_sensitive: true,
      insertion_order: 9,
      priority: 3,
      id: 42,
      position: "after_char",
      use_regex: true,
      key_groups: [["a", "b",],],
    },);
  });

  it("rejects traversal remoteIds with status 400 before any fetch", async () => {
    const h = harness(() => new Response("{}", { status: 200, },));
    const source = new ChubSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);
    for (const bad of [".", "..", "a", "a/b/c", "a//b", "../x",]) {
      let caught: unknown;
      try {
        await source.downloadLorebook(bad,);
      } catch (error) {
        caught = error;
      }

      expect((caught as { status?: number }).status,).toBe(400,);
    }

    expect(h.calls.length,).toBe(0,);
  });

  it("throws status 502 on malformed payload", async () => {
    const h = harness(() => new Response(JSON.stringify({ nope: true, },), { status: 200, },));
    const source = new ChubSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);
    let caught: unknown;
    try {
      await source.downloadLorebook("alice/kingdom-lore",);
    } catch (error) {
      caught = error;
    }

    expect((caught as { status?: number }).status,).toBe(502,);
  });
});
