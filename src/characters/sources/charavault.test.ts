// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/characters/sources/charavault.test.ts
//
// Fixture tests for CharaVaultSource: stubbed fetchImpl + fake-clock limiter.
// Fixtures use only fields documented in the verified clients (see
// .tmp/research/char-source-hosts-p3-audit-1217.md). No live network.

import { describe, expect, it, } from "bun:test";
import { CharaVaultSource, } from "./charavault";
import { ProviderRateLimiter, SourceBlockedError, } from "./rate-limiter";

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

function searchResponse(results: unknown[], total?: number,): Response {
  return new Response(JSON.stringify({ total: total ?? results.length, limit: 48, offset: 0, results, },), {
    status: 200,
    headers: { "content-type": "application/json", },
  },);
}

const ADLEY = {
  file: "Adley_5412114.png",
  folder: "cards",
  path: "/mnt/sde2/CharacterCards/chub/cards/Adley_5412114.png",
  name: "Adley",
  creator: "novelist_one",
  tags: ["Fantasy", "Adventure",],
  nsfw: false,
  description_preview: "A ranger patrolling the northern border.",
  indexed_at: "2026-02-10T12:00:00.000000",
  download_count: 340,
  has_lorebook: true,
};

describe("CharaVaultSource.search", () => {
  it("normalises results and builds params (limit/offset, tags, exclude_tags, sort)", async () => {
    const h = harness(() =>
      searchResponse([ADLEY, {
        file: "Twin Sensei_0f1e.png",
        name: "Twin Sensei",
        creator: "sensei_maker",
        nsfw: 1,
        indexed_at: "2026-02-11T15:30:00.000000",
      }, { name: "no file row", },], 42,)
    );

    const source = new CharaVaultSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    const page = await source.search({
      q: "adley",
      page: 3,
      pageSize: 999,
      tags: ["Fantasy",],
      excludeTags: ["gore",],
      sort: "most_downloaded",
    },);

    expect(page.total,).toBe(42,);
    expect(page.page,).toBe(3,);
    expect(page.pageSize,).toBe(48,);
    expect(page.items,).toEqual([{
      provider: "charavault",
      remoteId: "cards/Adley_5412114.png",
      name: "Adley",
      creator: "novelist_one",
      description: "A ranger patrolling the northern border.",
      tags: ["Fantasy", "Adventure",],
      nsfw: false,
      avatarUrl: "https://charavault.net/cards/thumb/cards/Adley_5412114.png",
      downloads: 340,
      updatedAt: "2026-02-10T12:00:00.000000",
    }, {
      provider: "charavault",
      remoteId: "cards/Twin Sensei_0f1e.png",
      name: "Twin Sensei",
      creator: "sensei_maker",
      description: undefined,
      tags: [],
      nsfw: true,
      avatarUrl: "https://charavault.net/cards/thumb/cards/Twin%20Sensei_0f1e.png",
      downloads: undefined,
      updatedAt: "2026-02-11T15:30:00.000000",
    },],);

    const params = new URL(h.calls[0]!.url,).searchParams;
    expect(h.calls[0]!.url.startsWith("https://charavault.net/api/cards?",),).toBe(true,);
    expect(params.get("q",),).toBe("adley",);
    expect(params.get("limit",),).toBe("48",);
    expect(params.get("offset",),).toBe("96",);
    expect(params.get("nsfw",),).toBe("false",);
    expect(params.get("tags",),).toBe("Fantasy",);
    expect(params.get("exclude_tags",),).toBe("gore",);
    expect(params.get("sort",),).toBe("most_downloaded",);
    expect(h.calls[0]!.headers.get("authorization",),).toBeNull();
    expect(h.calls[0]!.headers.get("user-agent",),).toContain("Mozilla/5.0",);
    expect(h.calls[0]!.headers.get("referer",),).toBe("https://charavault.net/",);
  });

  it("defaults: nsfw=false sent, unknown sort omitted, nsfw=true omits the param", async () => {
    const h = harness(() => searchResponse([], 0,));
    const source = new CharaVaultSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    await source.search({},);
    let params = new URL(h.calls[0]!.url,).searchParams;
    expect(params.get("limit",),).toBe("24",);
    expect(params.get("offset",),).toBe("0",);
    expect(params.get("nsfw",),).toBe("false",);
    expect(params.get("q",),).toBeNull();
    expect(params.get("sort",),).toBeNull();

    await source.search({ nsfw: true, sort: "bogus-sort", },);
    params = new URL(h.calls[1]!.url,).searchParams;
    expect(params.get("nsfw",),).toBeNull();
    expect(params.get("sort",),).toBeNull();
  });

  it("throws on malformed payloads without a results array", async () => {
    const h = harness(() =>
      new Response(JSON.stringify({ unexpected: true, },), {
        status: 200,
        headers: { "content-type": "application/json", },
      },)
    );

    const source = new CharaVaultSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    await expect(source.search({ q: "x", },),).rejects.toThrow(/unexpected charavault search response shape/,);
  });

  it("serves a repeated identical query from the limiter cache", async () => {
    const h = harness(() => searchResponse([ADLEY,], 1,));
    const source = new CharaVaultSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    const first = await source.search({ q: "adley", },);
    const second = await source.search({ q: "adley", },);

    expect(h.calls.length,).toBe(1,);
    expect(second,).toEqual(first,);
  });

  it("sends the bearer token when configured; 401 flips health to needs_key until next success", async () => {
    const h = harness((_url, index,) =>
      index === 0 ? new Response(null, { status: 401, },) : searchResponse([ADLEY,], 1,)
    );

    const source = new CharaVaultSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, accessToken: "sess_test", },);

    let caught: unknown;
    try {
      await source.search({ q: "adley", },);
    } catch (error) {
      caught = error;
    }

    expect(caught !== null && typeof caught === "object" && "status" in caught ? caught.status : undefined,).toBe(401,);
    expect(source.health(),).toBe("needs_key",);
    expect(h.calls[0]!.headers.get("authorization",),).toBe("Bearer sess_test",);

    await source.search({ q: "adley", },);
    h.advance(60_000,);
    expect(source.health(),).toBe("ok",);
  });

  it("maps 403 to blocked health via the limiter", async () => {
    const h = harness(() => new Response(null, { status: 403, },));
    const source = new CharaVaultSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    await expect(source.search({ q: "x", },),).rejects.toBeInstanceOf(SourceBlockedError,);
    expect(h.calls.length,).toBe(1,);
    expect(source.health(),).toBe("blocked",);
  });
});

describe("CharaVaultSource.download", () => {
  it("returns PNG bytes from the pinned download route without a token by default", async () => {
    const h = harness(() => new Response(new Uint8Array(PNG_BYTES,), { status: 200, },));
    const source = new CharaVaultSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    const bytes = await source.download("cards/Adley_5412114.png",);

    expect(Buffer.compare(bytes, PNG_BYTES,),).toBe(0,);
    expect(h.calls[0]!.url,).toBe("https://charavault.net/api/cards/download/cards/Adley_5412114.png",);
    expect(h.calls[0]!.headers.get("authorization",),).toBeNull();
  });

  it("defaults a bare file segment to the cards folder and encodes spaces", async () => {
    const h = harness(() => new Response(new Uint8Array(PNG_BYTES,), { status: 200, },));
    const source = new CharaVaultSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    await source.download("Twin Sensei_0f1e.png",);

    expect(h.calls[0]!.url,).toBe("https://charavault.net/api/cards/download/cards/Twin%20Sensei_0f1e.png",);
  });

  it("rejects malformed remoteIds before any fetch", async () => {
    const h = harness(() => new Response(new Uint8Array(PNG_BYTES,), { status: 200, },));
    const source = new CharaVaultSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    for (const bad of ["", "a/b/c", "/a/b", "a/", "a//b", "../b", "a/..", "./b", "a\\b/c", "a..b/c.png",]) {
      await expect(source.download(bad,),).rejects.toThrow(/invalid charavault remoteId/,);
    }

    expect(h.calls.length,).toBe(0,);
  });

  it("rejects non-PNG payloads", async () => {
    const h = harness(() => new Response("not a png card at all", { status: 200, },));
    const source = new CharaVaultSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    await expect(source.download("cards/x.png",),).rejects.toThrow(/not a PNG/,);
  });

  it("aborts bodies over the 16 MB cap", async () => {
    const oversize = Buffer.alloc(16 * 1024 * 1024 + 1,);
    Buffer.from(PNG_MAGIC,).copy(oversize,);
    const h = harness(() => new Response(new Uint8Array(oversize,), { status: 200, },));
    const source = new CharaVaultSource({ limiter: h.limiter, fetchImpl: h.fetchImpl, },);

    await expect(source.download("cards/x.png",),).rejects.toThrow(/exceeds 16777216 bytes/,);
  });
});

describe("CharaVaultSource.avatarUrl", () => {
  it("builds the thumbnail URL for folder/file and bare file ids", () => {
    const source = new CharaVaultSource();
    expect(source.avatarUrl("cards/Adley_5412114.png",),).toBe(
      "https://charavault.net/cards/thumb/cards/Adley_5412114.png",
    );

    expect(source.avatarUrl("Twin Sensei_0f1e.png",),).toBe(
      "https://charavault.net/cards/thumb/cards/Twin%20Sensei_0f1e.png",
    );
  });

  it("returns undefined for malformed remoteIds", () => {
    const source = new CharaVaultSource();
    for (const bad of ["../x", "a/b/c", "", "/a/b",]) {
      expect(source.avatarUrl(bad,),).toBeUndefined();
    }
  });
});
