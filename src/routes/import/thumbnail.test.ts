// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/routes/import/thumbnail.test.ts
//
// Thumbnail proxy route: valid PNG/JPEG/WebP bytes pass through with
// sniffed content type + cache header; non-images and oversize bodies
// are 415; wrong-host avatar URLs and unknown/avatar-less providers are
// 404 without any upstream fetch; unauthenticated is 401. Mirrors the
// remote.test.ts harness (test DB + signed JWT) with a stubbed fetch.
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { signJwt, } from "../../auth/jwt";
import type { CharacterSource, SourcePage, SourceSearchQuery, } from "../../characters/sources/types";
import type { AuthConfig, } from "../../config/schema/auth";
import { UserRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertSessions, insertUsers, } from "../../test-utils/insert-helpers";
import { thumbnailRoutes, } from "./thumbnail";

const JWT_SECRET = "test-secret-must-be-at-least-32-chars-long-aaaa";

const AUTH_CONFIG = {
  required: true,
  registrationOpen: false,
  sessionTimeoutHours: 24,
  maxSessionsPerUser: 5,
  demoUsername: "demo",
  demoAutoSetup: false,
  jwtSecret: JWT_SECRET,
  legacyOpaqueTokenFallback: false,
} as const satisfies AuthConfig;

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,],),
  Buffer.from("fake-png",),
],);

const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0,],), Buffer.from("fake-jpeg",),],);
const WEBP_BYTES = Buffer.concat([
  Buffer.from("RIFF",),
  Buffer.from([0x10, 0x00, 0x00, 0x00,],),
  Buffer.from("WEBP",),
  Buffer.from("fake-webp",),
],);

const defaultAvatarFor = (remoteId: string,): string => `https://cdn.example/${remoteId}/avatar.webp`;

class StubSource implements CharacterSource {
  readonly id = "chub";
  readonly hosts = ["cdn.example",] as const;
  avatarFor: ((remoteId: string,) => string | undefined) | undefined = defaultAvatarFor;

  health(): "ok" {
    return "ok";
  }

  async search(_query: SourceSearchQuery,): Promise<SourcePage> {
    return { items: [], total: 0, page: 1, pageSize: 24, };
  }

  async download(_remoteId: string,): Promise<Buffer> {
    return Buffer.alloc(0,);
  }

  avatarUrl(remoteId: string,): string | undefined {
    return this.avatarFor?.(remoteId,);
  }
}

class NoAvatarSource implements CharacterSource {
  readonly id = "noavatar";
  readonly hosts = ["cdn.example",] as const;

  health(): "ok" {
    return "ok";
  }

  async search(_query: SourceSearchQuery,): Promise<SourcePage> {
    return { items: [], total: 0, page: 1, pageSize: 24, };
  }

  async download(_remoteId: string,): Promise<Buffer> {
    return Buffer.alloc(0,);
  }
}

describe("character-source thumbnail proxy", () => {
  let db: Kysely<DB>;
  const stub = new StubSource();
  let calls: string[] = [];
  let handler: (url: string, index: number,) => Response = () =>
    new Response(new Uint8Array(PNG_BYTES,), { status: 200, },);

  const fetchImpl = (async (input: RequestInfo | URL,) => {
    const url = String(input,);
    calls.push(url,);
    return handler(url, calls.length - 1,);
  }) as typeof fetch;

  beforeAll(async () => {
    ({ db, } = await createTestDb());
    await insertUsers(db, "thumb-user", "Thumb User",);
  },);

  beforeEach(() => {
    calls = [];
    stub.avatarFor = defaultAvatarFor;
    handler = () => new Response(new Uint8Array(PNG_BYTES,), { status: 200, },);
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  async function tokenFor(username: string, role: UserRole,): Promise<string> {
    const { id, } = await db.selectFrom("users",).select("id",).where("username", "=", username,)
      .executeTakeFirstOrThrow();

    const sessionId = await insertSessions(
      db,
      id,
      `hash-${username}`,
      new Date(Date.now() + 86_400_000,).toISOString(),
    );

    return signJwt({ secret: JWT_SECRET, userId: id, role, sessionId, expiresInSeconds: 3600, },);
  }

  function app(sources: CharacterSource[] = [stub,],): Elysia {
    return new Elysia({ name: "test-thumbnail", },)
      .use(
        thumbnailRoutes({ database: db, config: { auth: AUTH_CONFIG, }, sources, fetchImpl, },),
      ) as unknown as Elysia;
  }

  function thumb(
    token: string | undefined,
    provider = "chub",
    remoteId = "creator/uuid-1",
    sources?: CharacterSource[],
  ): Promise<Response> {
    return app(sources,).handle(
      new Request(`http://localhost/api/character-sources/${provider}/thumbnail/${remoteId}`, {
        headers: token === undefined ? {} : { Authorization: `Bearer ${token}`, },
      },),
    );
  }

  test("serves PNG with sniffed content type and cache header", async () => {
    const token = await tokenFor("thumb-user", UserRole.User,);
    const res = await thumb(token,);

    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-type",),).toBe("image/png",);
    expect(res.headers.get("cache-control",),).toBe("public, max-age=86400",);
    expect(res.headers.get("content-length",),).toBe(String(PNG_BYTES.length,),);
    expect(Buffer.compare(Buffer.from(await res.arrayBuffer(),), PNG_BYTES,),).toBe(0,);
    expect(calls,).toEqual(["https://cdn.example/creator/uuid-1/avatar.webp",],);
  });

  test("accepts JPEG and WebP magic bytes", async () => {
    const token = await tokenFor("thumb-user", UserRole.User,);

    handler = () => new Response(new Uint8Array(JPEG_BYTES,), { status: 200, },);
    const jpeg = await thumb(token,);
    expect(jpeg.status,).toBe(200,);
    expect(jpeg.headers.get("content-type",),).toBe("image/jpeg",);

    handler = () => new Response(new Uint8Array(WEBP_BYTES,), { status: 200, },);
    const webp = await thumb(token,);
    expect(webp.status,).toBe(200,);
    expect(webp.headers.get("content-type",),).toBe("image/webp",);
  });

  test("rejects HTML and text bytes as 415", async () => {
    const token = await tokenFor("thumb-user", UserRole.User,);

    handler = () => new Response("<html><body>not an image</body></html>", { status: 200, },);
    expect((await thumb(token,)).status,).toBe(415,);

    handler = () => new Response("plain text payload", { status: 200, },);
    expect((await thumb(token,)).status,).toBe(415,);
  });

  test("rejects bodies over the 2 MB cap as 415", async () => {
    const token = await tokenFor("thumb-user", UserRole.User,);
    const oversize = Buffer.alloc(2 * 1024 * 1024 + 1,);
    Buffer.from([0x89, 0x50, 0x4e, 0x47,],).copy(oversize,);
    handler = () => new Response(new Uint8Array(oversize,), { status: 200, },);

    expect((await thumb(token,)).status,).toBe(415,);
  });

  test("wrong-host avatarUrl is 404 and never fetched", async () => {
    const token = await tokenFor("thumb-user", UserRole.User,);
    stub.avatarFor = () => "https://evil.example/avatar.webp";

    const res = await thumb(token,);

    expect(res.status,).toBe(404,);
    expect(calls,).toEqual([],);
  });

  test("unknown provider is 404", async () => {
    const token = await tokenFor("thumb-user", UserRole.User,);
    const res = await thumb(token, "nope",);

    expect(res.status,).toBe(404,);
    expect(calls,).toEqual([],);
  });

  test("provider without avatarUrl is 404", async () => {
    const token = await tokenFor("thumb-user", UserRole.User,);
    const res = await thumb(token, "noavatar", "creator/uuid-1", [new NoAvatarSource(),],);

    expect(res.status,).toBe(404,);
    expect(calls,).toEqual([],);
  });

  test("unauthenticated request is 401", async () => {
    const res = await thumb(undefined,);

    expect(res.status,).toBe(401,);
    expect(calls,).toEqual([],);
  });

  test("upstream failure is 502", async () => {
    const token = await tokenFor("thumb-user", UserRole.User,);
    handler = () => new Response(null, { status: 500, },);

    expect((await thumb(token,)).status,).toBe(502,);
  });

  test("follows a redirect to an allowed host", async () => {
    const token = await tokenFor("thumb-user", UserRole.User,);
    handler = (_url, index,) =>
      index === 0
        ? new Response(null, { status: 302, headers: { location: "https://cdn.example/redirected.webp", }, },)
        : new Response(new Uint8Array(PNG_BYTES,), { status: 200, },);

    const res = await thumb(token,);

    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-type",),).toBe("image/png",);
    expect(calls,).toEqual([
      "https://cdn.example/creator/uuid-1/avatar.webp",
      "https://cdn.example/redirected.webp",
    ],);
  });

  test("redirect to a disallowed host is 502 and never fetched", async () => {
    const token = await tokenFor("thumb-user", UserRole.User,);
    handler = () => new Response(null, { status: 302, headers: { location: "https://evil.example/avatar.webp", }, },);

    const res = await thumb(token,);

    expect(res.status,).toBe(502,);
    expect(calls,).toEqual(["https://cdn.example/creator/uuid-1/avatar.webp",],);
  });
});
