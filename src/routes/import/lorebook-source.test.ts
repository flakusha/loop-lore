// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/routes/import/lorebook-source.test.ts
//
// Lorebook source routes: lorebook-search forwards to lorebook-capable
// sources (404 otherwise); import-lorebook requires import.own, only
// touches owned actors, validates remoteId before any download, and
// appends entries without creating a new actor.
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { signJwt, } from "../../auth/jwt";
import { SourceBlockedError, SourceRateLimitedError, } from "../../characters/sources/rate-limiter";
import type { CharacterSource, LorebookSource, SourcePage, SourceSearchQuery, } from "../../characters/sources/types";
import type { LorebookData, } from "../../characters/spec";
import type { AuthConfig, } from "../../config/schema/auth";
import { UserRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertSessions, insertUsers, } from "../../test-utils/insert-helpers";
import { lorebookSourceRoutes, } from "./lorebook-source";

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

const LOREBOOK: LorebookData = {
  name: "Kingdom Lore",
  entries: [{
    keys: ["kingdom",],
    content: "A kingdom.",
    enabled: true,
    insertion_order: 5,
    case_sensitive: false,
    name: "Kingdom",
    priority: 3,
    id: 1,
    selective: true,
    constant: false,
    position: "before_char",
  }, {
    keys: ["forest",],
    content: "A forest.",
    enabled: true,
    insertion_order: 6,
    case_sensitive: false,
    name: "Forest",
    priority: 10,
    id: 2,
    selective: false,
    constant: true,
    position: "after_char",
  },],
};

class StubLorebookSource implements CharacterSource, LorebookSource {
  readonly id = "chub";
  readonly hosts = ["api.chub.ai",] as const;
  searches: SourceSearchQuery[] = [];
  downloads: string[] = [];
  searchError: unknown;
  downloadError: unknown;
  health(): "ok" {
    return "ok";
  }
  async search(_q: SourceSearchQuery,): Promise<SourcePage> {
    return { items: [], total: 0, page: 1, pageSize: 24, };
  }
  async download(_r: string,): Promise<Buffer> {
    return Buffer.alloc(0,);
  }
  async searchLorebooks(query: SourceSearchQuery,): Promise<SourcePage> {
    this.searches.push(query,);
    if (this.searchError !== undefined) { throw this.searchError; }
    return {
      items: [{
        provider: "chub",
        remoteId: "creator/kingdom-lore",
        name: "Kingdom Lore",
        creator: "creator",
        tags: ["fantasy",],
        nsfw: false,
      },],
      total: 1,
      page: query.page ?? 1,
      pageSize: query.pageSize ?? 24,
    };
  }
  async downloadLorebook(remoteId: string,): Promise<LorebookData> {
    this.downloads.push(remoteId,);
    if (this.downloadError !== undefined) { throw this.downloadError; }
    return LOREBOOK;
  }
}

class PlainSource implements CharacterSource {
  readonly id = "plain";
  readonly hosts = ["api.chub.ai",] as const;
  health(): "ok" {
    return "ok";
  }
  async search(_q: SourceSearchQuery,): Promise<SourcePage> {
    return { items: [], total: 0, page: 1, pageSize: 24, };
  }
  async download(_r: string,): Promise<Buffer> {
    return Buffer.alloc(0,);
  }
}

describe("lorebook source routes", () => {
  let db: Kysely<DB>;
  const stub = new StubLorebookSource();
  let ownerId = "";
  let otherId = "";

  beforeAll(async () => {
    ({ db, } = await createTestDb());
    ownerId = await insertUsers(db, "lb-owner", "Owner",);
    otherId = await insertUsers(db, "lb-other", "Other",);
    await insertUsers(db, "lb-viewer", "Viewer", { role: UserRole.Viewer, },);
    await insertActors(db, "Owned Char", { id: "actor-owned", user_id: ownerId, },);
    await insertActors(db, "Other Char", { id: "actor-other", user_id: otherId, },);
  },);

  beforeEach(() => {
    stub.searches = [];
    stub.downloads = [];
    stub.searchError = undefined;
    stub.downloadError = undefined;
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

  function app(sources: CharacterSource[] = [stub, plainStub(),],): Elysia {
    return new Elysia({ name: "test-lorebook-source", },).use(
      lorebookSourceRoutes({ database: db, config: { auth: AUTH_CONFIG, }, sources, },),
    ) as unknown as Elysia;
  }

  function plainStub(): CharacterSource {
    return new PlainSource();
  }

  test("lorebook-search forwards and normalises", async () => {
    const token = await tokenFor("lb-owner", UserRole.User,);
    const res = await app().handle(
      new Request("http://localhost/api/character-sources/chub/lorebook-search?q=king&page=2&pageSize=5", {
        headers: { Authorization: `Bearer ${token}`, },
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { items: { remoteId: string }[]; total: number };
    expect(body.items[0]!.remoteId,).toBe("creator/kingdom-lore",);
    expect(body.total,).toBe(1,);
    expect(stub.searches[0]!.q,).toBe("king",);
    expect(stub.searches[0]!.page,).toBe(2,);
    expect(stub.searches[0]!.pageSize,).toBe(5,);
  });

  test("unsupported provider is 404 for search and import", async () => {
    const token = await tokenFor("lb-owner", UserRole.User,);
    const search = await app().handle(
      new Request("http://localhost/api/character-sources/plain/lorebook-search?q=x", {
        headers: { Authorization: `Bearer ${token}`, },
      },),
    );

    expect(search.status,).toBe(404,);
    const imp = await app().handle(
      new Request("http://localhost/api/actors/actor-owned/import-lorebook", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", },
        body: JSON.stringify({ provider: "plain", remoteId: "creator/slug", },),
      },),
    );

    expect(imp.status,).toBe(404,);
    expect(stub.downloads,).toEqual([],);
  });

  test("import creates lore entries for owned actor and no new actor", async () => {
    const token = await tokenFor("lb-owner", UserRole.User,);
    const before = await db.selectFrom("actors",).select((eb,) => eb.fn.countAll().as("n",)).executeTakeFirst();
    const res = await app().handle(
      new Request("http://localhost/api/actors/actor-owned/import-lorebook", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", },
        body: JSON.stringify({ provider: "chub", remoteId: "creator/kingdom-lore", },),
      },),
    );

    expect(res.status,).toBe(201,);
    const body = await res.json() as { imported: number; warnings: string[] };
    expect(body.imported,).toBe(2,);
    expect(body.warnings,).toEqual([],);
    expect(stub.downloads,).toEqual(["creator/kingdom-lore",],);
    const rows = await db.selectFrom("actor_lore_entries",).selectAll().where("actor_id", "=", "actor-owned",)
      .execute();

    expect(rows,).toHaveLength(2,);
    const after = await db.selectFrom("actors",).select((eb,) => eb.fn.countAll().as("n",)).executeTakeFirst();
    expect(Number(after!.n,),).toBe(Number(before!.n,),);
  });

  test("other user's actor is 404 and never downloaded", async () => {
    const token = await tokenFor("lb-owner", UserRole.User,);
    const res = await app().handle(
      new Request("http://localhost/api/actors/actor-other/import-lorebook", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", },
        body: JSON.stringify({ provider: "chub", remoteId: "creator/kingdom-lore", },),
      },),
    );

    expect(res.status,).toBe(404,);
    expect(stub.downloads,).toEqual([],);
  });

  test("traversal remoteId is 400 and never downloaded", async () => {
    const token = await tokenFor("lb-owner", UserRole.User,);
    for (const remoteId of ["../x", "a", "a/b/c", "a//b",]) {
      const res = await app().handle(
        new Request("http://localhost/api/actors/actor-owned/import-lorebook", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", },
          body: JSON.stringify({ provider: "chub", remoteId, },),
        },),
      );

      expect(res.status,).toBe(400,);
    }

    expect(stub.downloads,).toEqual([],);
  });

  test("viewer role is 403", async () => {
    const token = await tokenFor("lb-viewer", UserRole.Viewer,);
    const res = await app().handle(
      new Request("http://localhost/api/actors/actor-owned/import-lorebook", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", },
        body: JSON.stringify({ provider: "chub", remoteId: "creator/kingdom-lore", },),
      },),
    );

    expect(res.status,).toBe(403,);
    expect(stub.downloads,).toEqual([],);
  });

  test("comma-string tags/excludeTags are split into lists", async () => {
    const token = await tokenFor("lb-owner", UserRole.User,);
    const res = await app().handle(
      new Request("http://localhost/api/character-sources/chub/lorebook-search?tags=fantasy,%20world&excludeTags=", {
        headers: { Authorization: `Bearer ${token}`, },
      },),
    );

    expect(res.status,).toBe(200,);
    expect(stub.searches[0]!.tags,).toEqual(["fantasy", "world",],);
    expect(stub.searches[0]!.excludeTags,).toBeUndefined();
  });

  test("provider failures map to 503/429/400/502 with public codes", async () => {
    const token = await tokenFor("lb-owner", UserRole.User,);
    const cases: [unknown, number, string | undefined,][] = [
      [new SourceBlockedError(9000,), 503, "source_blocked",],
      [new SourceRateLimitedError(5000,), 429, "rate_limited",],
      [Object.assign(new Error("bad id",), { status: 400, },), 400, undefined,],
      [new Error("upstream exploded",), 502, undefined,],
    ];

    for (const [error, status, code,] of cases) {
      stub.searchError = error;
      const res = await app().handle(
        new Request("http://localhost/api/character-sources/chub/lorebook-search?q=x", {
          headers: { Authorization: `Bearer ${token}`, },
        },),
      );

      expect(res.status,).toBe(status,);
      const body = await res.json() as { data?: { code?: string } };
      expect(body.data?.code,).toBe(code,);
    }
  });

  test("blocked download maps to 503 source_blocked", async () => {
    const token = await tokenFor("lb-owner", UserRole.User,);
    stub.downloadError = new SourceBlockedError(3000,);
    const res = await app().handle(
      new Request("http://localhost/api/actors/actor-owned/import-lorebook", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", },
        body: JSON.stringify({ provider: "chub", remoteId: "creator/kingdom-lore", },),
      },),
    );

    expect(res.status,).toBe(503,);
    const body = await res.json() as { data?: { code?: string } };
    expect(body.data?.code,).toBe("source_blocked",);
  });
});
