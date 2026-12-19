// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
//
// src/routes/import/source-update.test.ts
//
// Source-update routes: unsupported-source 404 (provider never called),
// unknown/current/update_available status, field-level diff, and subset
// apply preserving local edits while bumping character_version +
// row_version. Harness is createTestDb (full migration chain, incl.
// 047_actor_source_columns), mirroring remote.test.ts.

import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { signJwt, } from "../../auth/jwt";
import type { CharacterSource, SourcePage, } from "../../characters/sources/types";
import type { AuthConfig, } from "../../config/schema/auth";
import { UserRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertSessions, insertUsers, } from "../../test-utils/insert-helpers";
import { sourceUpdateRoutes, } from "./source-update";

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

interface CardData {
  name: string;
  description: string;
  personality: string;
  appearance: string;
  scenario: string;
  first_mes: string;
  mes_example: string;
  system_prompt: string;
  post_history_instructions: string;
  creator_notes: string;
  character_version?: string;
}

class StubSource implements CharacterSource {
  readonly id = "chub";
  readonly hosts = ["api.chub.ai",] as const;
  downloads = 0;
  cardData: CardData = baseCard();

  health(): "ok" {
    return "ok";
  }

  async search(): Promise<SourcePage> {
    return { items: [], total: 0, page: 1, pageSize: 20, };
  }

  async download(): Promise<Buffer> {
    this.downloads += 1;
    return Buffer.from(
      JSON.stringify({
        spec: "chara_card_v2",
        spec_version: "2.0",
        data: this.cardData,
      },),
      "utf8",
    );
  }
}

function baseCard(overrides: Partial<CardData> = {},): CardData {
  return {
    name: "Remote Card",
    description: "remote description v2",
    personality: "remote personality",
    appearance: "remote appearance",
    scenario: "remote scenario",
    first_mes: "remote greeting v2",
    mes_example: "remote example",
    system_prompt: "remote system",
    post_history_instructions: "remote phi",
    creator_notes: "remote notes",
    character_version: "2.0",
    ...overrides,
  };
}

interface CheckBody {
  status: string;
  localVersion: string | null;
  remoteVersion: string | null;
  sourceHost: string;
  diff: { field: string; localValue: string; remoteValue: string }[];
}

interface ErrorBodyShape {
  error?: string;
  data?: { code?: string };
}

describe("source-update routes", () => {
  let db: Kysely<DB>;
  const stub = new StubSource();
  let ownerId = "";
  let counter = 0;

  beforeAll(async () => {
    ({ db, } = await createTestDb());
    await insertUsers(db, "su-owner", "SU Owner",);
    await insertUsers(db, "su-other", "SU Other",);
    ownerId = (await db.selectFrom("users",).select("id",).where("username", "=", "su-owner",)
      .executeTakeFirstOrThrow()).id;
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  async function tokenFor(username: string,): Promise<string> {
    const { id, } = await db.selectFrom("users",).select("id",).where("username", "=", username,)
      .executeTakeFirstOrThrow();

    const sessionId = await insertSessions(
      db,
      id,
      `hash-${username}`,
      new Date(Date.now() + 86_400_000,).toISOString(),
    );

    return signJwt({ secret: JWT_SECRET, userId: id, role: UserRole.User, sessionId, expiresInSeconds: 3600, },);
  }

  function app(): Elysia {
    return new Elysia({ name: "test-source-update", },)
      .use(
        sourceUpdateRoutes({ database: db, config: { auth: AUTH_CONFIG, }, sources: [stub,], },),
      ) as unknown as Elysia;
  }

  async function insertActor(overrides: Record<string, unknown> = {},): Promise<string> {
    counter += 1;
    const id = `su-actor-${counter}`;
    await db.insertInto("actors",).values({
      id,
      actor_type: "character",
      display_name: "Remote Card",
      user_id: ownerId,
      owner_id: ownerId,
      description: "local description",
      personality: "remote personality",
      appearance: "remote appearance",
      scenario: "remote scenario",
      welcome_message: "local greeting",
      mes_example: "remote example",
      system_prompt: "remote system",
      post_history_instructions: "remote phi",
      creator_notes: "remote notes",
      character_version: "1.0",
      settings: "{}",
      source_host: "api.chub.ai",
      source_path: "someone/remote-card",
      source_url: "https://chub.ai/characters/someone/remote-card",
      row_version: 0,
      ...overrides,
    } as never,).execute();

    return id;
  }

  async function check(actorId: string, token: string,): Promise<Response> {
    return app().handle(
      new Request(`http://localhost/api/actors/${actorId}/source-update`, {
        headers: { Authorization: `Bearer ${token}`, },
      },),
    );
  }

  test("missing source is 404 unsupported_source and provider is not called", async () => {
    stub.cardData = baseCard();
    stub.downloads = 0;
    const actorId = await insertActor({ source_host: null, source_path: null, source_url: null, },);
    const token = await tokenFor("su-owner",);
    const res = await check(actorId, token,);

    expect(res.status,).toBe(404,);
    const body = await res.json() as ErrorBodyShape;
    expect(body.data?.code,).toBe("unsupported_source",);
    expect(stub.downloads,).toBe(0,);
  });

  test("settings.source fallback resolves pre-migration rows (status current)", async () => {
    stub.cardData = baseCard({
      description: "local description",
      first_mes: "local greeting",
      character_version: "1.0",
    },);

    const settings = JSON.stringify({
      source: {
        host: "api.chub.ai",
        remoteId: "someone/remote-card",
        url: "https://chub.ai/characters/someone/remote-card",
        fetchedAt: "2026-01-01T00:00:00.000Z",
      },
    },);

    const actorId = await insertActor({
      source_host: null,
      source_path: null,
      source_url: null,
      settings,
    },);

    const token = await tokenFor("su-owner",);
    const res = await check(actorId, token,);

    expect(res.status,).toBe(200,);
    const body = await res.json() as CheckBody;
    expect(body.status,).toBe("current",);
    expect(body.localVersion,).toBe("1.0",);
    expect(body.remoteVersion,).toBe("1.0",);
    expect(body.diff,).toEqual([],);
  });

  test("both versions empty -> status unknown", async () => {
    stub.cardData = baseCard({ character_version: undefined, },);
    const actorId = await insertActor({ character_version: null, },);
    const token = await tokenFor("su-owner",);
    const res = await check(actorId, token,);

    expect(res.status,).toBe(200,);
    const body = await res.json() as CheckBody;
    expect(body.status,).toBe("unknown",);
    expect(body.localVersion,).toBeNull();
    expect(body.remoteVersion,).toBeNull();
  });

  test("version differs -> update_available and diff lists only changed fields", async () => {
    stub.cardData = baseCard();
    const actorId = await insertActor();
    const token = await tokenFor("su-owner",);
    const res = await check(actorId, token,);

    expect(res.status,).toBe(200,);
    const body = await res.json() as CheckBody;
    expect(body.status,).toBe("update_available",);
    expect(body.localVersion,).toBe("1.0",);
    expect(body.remoteVersion,).toBe("2.0",);
    expect(body.sourceHost,).toBe("api.chub.ai",);
    expect(body.diff.map((d,) => d.field),).toEqual(["description", "first_mes",],);
    expect(body.diff[0],).toEqual({
      field: "description",
      localValue: "local description",
      remoteValue: "remote description v2",
    },);
  });

  test("apply subset preserves unselected local edits and bumps versions", async () => {
    stub.cardData = baseCard();
    const actorId = await insertActor({ personality: "my local edit", row_version: 3, },);
    const token = await tokenFor("su-owner",);
    const res = await app().handle(
      new Request(`http://localhost/api/actors/${actorId}/source-update/apply`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", },
        body: JSON.stringify({ fields: ["description",], },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { applied: string[]; characterVersion: string | null };
    expect(body.applied,).toEqual(["description",],);
    expect(body.characterVersion,).toBe("2.0",);

    const row = await db.selectFrom("actors",)
      .select(["description", "personality", "welcome_message", "character_version", "row_version",],)
      .where("id", "=", actorId,)
      .executeTakeFirstOrThrow();

    expect(row.description,).toBe("remote description v2",);
    expect(row.personality,).toBe("my local edit",);
    expect(row.welcome_message,).toBe("local greeting",);
    expect(row.character_version,).toBe("2.0",);
    expect(Number(row.row_version,),).toBe(4,);
  });

  test("apply with an unknown field is 400 and downloads nothing", async () => {
    stub.cardData = baseCard();
    stub.downloads = 0;
    const actorId = await insertActor();
    const token = await tokenFor("su-owner",);
    const res = await app().handle(
      new Request(`http://localhost/api/actors/${actorId}/source-update/apply`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", },
        body: JSON.stringify({ fields: ["bogus_field",], },),
      },),
    );

    expect(res.status,).toBe(400,);
    expect(stub.downloads,).toBe(0,);
  });

  test("another user's actor is 404 and provider is not called", async () => {
    stub.cardData = baseCard();
    stub.downloads = 0;
    const actorId = await insertActor();
    const token = await tokenFor("su-other",);
    const res = await check(actorId, token,);

    expect(res.status,).toBe(404,);
    expect(stub.downloads,).toBe(0,);
  });
});
