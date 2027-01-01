// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Remote character-source routes: sources list, provider search (incl.
 * 404/429 mapping), and import-remote (happy path with provenance,
 * dedupe 409, import.own 403, blocked download 503) against a stub
 * CharacterSource.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { signJwt, } from "../../auth/jwt";
import { SourceBlockedError, SourceRateLimitedError, } from "../../characters/sources/rate-limiter";
import type { CharacterSource, SourcePage, SourceSearchQuery, } from "../../characters/sources/types";
import type { AuthConfig, } from "../../config/schema/auth";
import { UserRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertSessions, insertUsers, } from "../../test-utils/insert-helpers";
import { importRoutes, } from "./index";
import { remoteImportRoutes, } from "./remote";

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

class StubSource implements CharacterSource {
  readonly id = "chub";
  readonly hosts = ["api.chub.ai", "avatars.charhub.io",] as const;
  lastQuery: SourceSearchQuery | undefined;
  searchError: unknown;
  downloadError: unknown;

  health(): "ok" {
    return "ok";
  }

  async search(query: SourceSearchQuery,): Promise<SourcePage> {
    this.lastQuery = query;
    if (this.searchError) { throw this.searchError; }
    return {
      items: [{
        provider: "chub",
        remoteId: "someone/remote-card",
        name: "Remote Card",
        tags: ["test",],
        nsfw: false,
      },],
      total: 1,
      page: query.page ?? 1,
      pageSize: query.pageSize ?? 20,
    };
  }

  async download(_remoteId: string,): Promise<Buffer> {
    if (this.downloadError) { throw this.downloadError; }
    return Buffer.from(
      JSON.stringify({
        spec: "chara_card_v2",
        spec_version: "2.0",
        data: { name: "Remote Card", description: "Imported remotely", first_mes: "Hi", },
      },),
      "utf8",
    );
  }
}

interface ErrorBodyShape {
  error?: string;
  data?: { code?: string; retryAfterMs?: number; actorId?: string };
}

describe("remote character-source routes", () => {
  let db: Kysely<DB>;
  const stub = new StubSource();

  beforeAll(async () => {
    ({ db, } = await createTestDb());
    await insertUsers(db, "remote-user", "Remote User",);
    await insertUsers(db, "remote-viewer", "Remote Viewer", { role: "viewer", } as never,);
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

  function app(): Elysia {
    return new Elysia({ name: "test-remote-import", },)
      .use(importRoutes({ database: db, config: { auth: AUTH_CONFIG, }, sources: [stub,], },),) as unknown as Elysia;
  }

  async function ownedActorWithRemoteId(
    remoteId: string,
  ): Promise<{ id: string; settings: string | null } | undefined> {
    const { id, } = await db.selectFrom("users",).select("id",).where("username", "=", "remote-user",)
      .executeTakeFirstOrThrow();

    const rows = await db.selectFrom("actors",).select(["id", "settings",],)
      .where("user_id", "=", id,).execute();

    return rows.find((row,) => row.settings?.includes(remoteId,));
  }

  test("lists sources with label and health", async () => {
    const token = await tokenFor("remote-user", UserRole.User,);
    const res = await app().handle(
      new Request("http://localhost/api/character-sources", {
        headers: { Authorization: `Bearer ${token}`, },
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { id: string; label: string; health: string }[];
    expect(body,).toEqual([{ id: "chub", label: "Chub.ai", health: "ok", },],);
  });

  test("searches a provider and forwards the query", async () => {
    stub.searchError = undefined;
    const token = await tokenFor("remote-user", UserRole.User,);
    const res = await app().handle(
      new Request("http://localhost/api/character-sources/chub/search?q=remote&page=2", {
        headers: { Authorization: `Bearer ${token}`, },
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as SourcePage;
    expect(body.items[0]?.name,).toBe("Remote Card",);
    expect(body.page,).toBe(2,);
    expect(stub.lastQuery?.q,).toBe("remote",);
  });

  test("unknown provider search is 404", async () => {
    const token = await tokenFor("remote-user", UserRole.User,);
    const res = await app().handle(
      new Request("http://localhost/api/character-sources/nope/search", {
        headers: { Authorization: `Bearer ${token}`, },
      },),
    );

    expect(res.status,).toBe(404,);
  });

  test("rate-limited search maps to 429 with retryAfterMs", async () => {
    stub.searchError = new SourceRateLimitedError(1234,);
    try {
      const token = await tokenFor("remote-user", UserRole.User,);
      const res = await app().handle(
        new Request("http://localhost/api/character-sources/chub/search", {
          headers: { Authorization: `Bearer ${token}`, },
        },),
      );

      expect(res.status,).toBe(429,);
      const body = await res.json() as ErrorBodyShape;
      expect(body.data?.code,).toBe("rate_limited",);
      expect(body.data?.retryAfterMs,).toBe(1234,);
    } finally {
      stub.searchError = undefined;
    }
  });

  function importRemote(token: string, remoteId: string,): Promise<Response> {
    return app().handle(
      new Request("http://localhost/api/actors/import-remote", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", },
        body: JSON.stringify({ provider: "chub", remoteId, },),
      },),
    );
  }

  test("import-remote imports with provenance, then dedupes with 409", async () => {
    stub.downloadError = undefined;
    const token = await tokenFor("remote-user", UserRole.User,);
    const res = await importRemote(token, "someone/remote-card",);
    expect(res.status,).toBe(201,);

    const actor = await ownedActorWithRemoteId("someone/remote-card",);
    expect(actor,).toBeDefined();
    const settings = JSON.parse(actor?.settings ?? "{}",) as { source?: { host?: string; remoteId?: string } };
    expect(settings.source?.host,).toBe("api.chub.ai",);
    expect(settings.source?.remoteId,).toBe("someone/remote-card",);

    const dup = await importRemote(token, "someone/remote-card",);
    expect(dup.status,).toBe(409,);
    const dupBody = await dup.json() as ErrorBodyShape;
    expect(dupBody.data?.code,).toBe("already_imported",);
    expect(dupBody.data?.actorId,).toBe(actor?.id,);
  });

  test("role without import.own gets 403", async () => {
    const token = await tokenFor("remote-viewer", UserRole.Viewer,);
    const res = await importRemote(token, "someone/viewer-card",);
    expect(res.status,).toBe(403,);
  });

  test("blocked download maps to 503", async () => {
    stub.downloadError = new SourceBlockedError(9000,);
    try {
      const token = await tokenFor("remote-user", UserRole.User,);
      const res = await importRemote(token, "someone/blocked-card",);
      expect(res.status,).toBe(503,);
      const body = await res.json() as ErrorBodyShape;
      expect(body.data?.code,).toBe("source_blocked",);
    } finally {
      stub.downloadError = undefined;
    }
  });

  test("remoteImportRoutes mounts standalone and lists sources", async () => {
    const token = await tokenFor("remote-user", UserRole.User,);
    const standalone = new Elysia({ name: "test-remote-standalone", },)
      .use(
        remoteImportRoutes({ database: db, config: { auth: AUTH_CONFIG, }, sources: [stub,], }, "/api/v1",),
      ) as unknown as Elysia;

    const res = await standalone.handle(
      new Request("http://localhost/api/v1/character-sources", {
        headers: { authorization: `Bearer ${token}`, },
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { id: string }[];
    expect(body.map((s,) => s.id),).toContain("chub",);
  });
});
