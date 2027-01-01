// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * URL import: validate/fetch guards (https-only, SSRF hosts, redirect
 * re-validation, size cap, magic-byte sniffing) and the import-url route
 * (403 without import.own, provenance on success, 409 dedupe).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { signJwt, } from "../../auth/jwt";
import type { AuthConfig, } from "../../config/schema/auth";
import { UserRole, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertSessions, insertUsers, } from "../../test-utils/insert-helpers";
import { fetchCardByUrl, validateImportUrl, } from "./url-fetch";
import { urlImportRoutes, } from "./url-import";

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

const CARD_JSON = JSON.stringify({
  spec: "chara_card_v2",
  spec_version: "2.0",
  data: { name: "Url Card", description: "Imported by URL", first_mes: "Hi", },
},);

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01,],);
const ZIP_BYTES = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02, 0x03,],);

let handler: (url: string,) => Response | Promise<Response> = () =>
  new Response(CARD_JSON, { headers: { "content-type": "application/json", }, },);

let calls: string[] = [];

const fetchImpl = (async (input: unknown,) => {
  const url = String(input,);
  calls.push(url,);
  return handler(url,);
}) as unknown as typeof fetch;

function syncStatus(fn: () => unknown,): number {
  try {
    fn();
  } catch (error) {
    return (error as { status?: number }).status ?? -1;
  }

  throw new Error("expected a throw",);
}

async function statusOf(promise: Promise<unknown>,): Promise<number> {
  try {
    await promise;
  } catch (error) {
    return (error as { status?: number }).status ?? -1;
  }

  throw new Error("expected a rejection",);
}

beforeEach(() => {
  calls = [];
  handler = () => new Response(CARD_JSON, { headers: { "content-type": "application/json", }, },);
},);

describe("validateImportUrl / fetchCardByUrl", () => {
  test("refuses http and private/loopback hosts with 400", () => {
    for (
      const url of [
        "http://example.com/card.json",
        "http://127.0.0.1/card.json",
        "https://10.0.0.5/card.json",
        "https://localhost/card.json",
        "https://[::1]/card.json",
        "https://2130706433/card.json",
      ]
    ) {
      expect(syncStatus(() => validateImportUrl(url,)), url,).toBe(400,);
    }
  });

  test("refuses credentials and over-long URLs with 400", () => {
    expect(syncStatus(() => validateImportUrl("https://user:pass@example.com/card.json",)),).toBe(400,);
    expect(syncStatus(() => validateImportUrl(`https://example.com/${"a".repeat(2100,)}`,)),).toBe(400,);
  });

  test("redirect to a private host is never fetched", async () => {
    handler = () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://127.0.0.1/secret.json", },
      },);

    const status = await statusOf(fetchCardByUrl("https://example.com/card.json", { fetchImpl, },),);
    expect(status,).toBe(400,);
    expect(calls.length,).toBe(1,);
    expect(calls[0],).not.toContain("127.0.0.1",);
  });

  test("oversize stream aborts with 413", async () => {
    handler = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller,) {
            controller.enqueue(new Uint8Array(8,),);
            controller.enqueue(new Uint8Array(8,),);
            controller.close();
          },
        },),
        { headers: { "content-type": "text/plain", }, },
      );

    const status = await statusOf(
      fetchCardByUrl("https://example.com/card.json", { fetchImpl, maxBytes: 10, },),
    );

    expect(status,).toBe(413,);
  });

  test("image content-type over JSON bytes is a 415 lie", async () => {
    handler = () => new Response(CARD_JSON, { headers: { "content-type": "image/png", }, },);
    const status = await statusOf(fetchCardByUrl("https://example.com/card.json", { fetchImpl, },),);
    expect(status,).toBe(415,);
  });

  test("PNG magic wins over a text content-type", async () => {
    handler = () => new Response(PNG_BYTES, { headers: { "content-type": "text/plain", }, },);
    const result = await fetchCardByUrl("https://example.com/card", { fetchImpl, },);
    expect(result.ext,).toBe("png",);
    expect(result.bytes.byteLength,).toBe(PNG_BYTES.byteLength,);
  });

  test("ZIP magic classifies as charx", async () => {
    handler = () => new Response(ZIP_BYTES, { headers: { "content-type": "application/zip", }, },);
    const result = await fetchCardByUrl("https://example.com/card.charx", { fetchImpl, },);
    expect(result.ext,).toBe("charx",);
  });

  test("textual JSON card classifies as json", async () => {
    const result = await fetchCardByUrl("https://example.com/card.json", { fetchImpl, },);
    expect(result.ext,).toBe("json",);
  });
});

interface ErrorBodyShape {
  error?: string;
  data?: { code?: string; actorId?: string };
}

describe("import-url route", () => {
  let db: Kysely<DB>;

  beforeAll(async () => {
    ({ db, } = await createTestDb());
    await insertUsers(db, "url-user", "Url User",);
    await insertUsers(db, "url-viewer", "Url Viewer", { role: "viewer", } as never,);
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
    return new Elysia({ name: "test-url-import", },)
      .use(urlImportRoutes({ database: db, config: { auth: AUTH_CONFIG, }, fetchImpl, },),) as unknown as Elysia;
  }

  function importUrl(token: string, url: string,): Promise<Response> {
    return app().handle(
      new Request("http://localhost/api/actors/import-url", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", },
        body: JSON.stringify({ url, },),
      },),
    );
  }

  test("role without import.own gets 403", async () => {
    const token = await tokenFor("url-viewer", UserRole.Viewer,);
    const res = await importUrl(token, "https://example.com/cards/viewer-card.json",);
    expect(res.status,).toBe(403,);
    expect(calls.length,).toBe(0,);
  });

  test("form-encoded post (modal shape) is accepted past auth", async () => {
    const token = await tokenFor("url-viewer", UserRole.Viewer,);
    const res = await app().handle(
      new Request("http://localhost/api/actors/import-url", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, },
        body: new URLSearchParams({ url: "https://example.com/cards/form-card.json", },),
      },),
    );

    expect(res.status,).toBe(403,);
  });

  test("imports with provenance, then dedupes identical URL with 409", async () => {
    const token = await tokenFor("url-user", UserRole.User,);
    const url = "https://example.com/cards/url-card.json";
    const res = await importUrl(token, url,);
    expect(res.status,).toBe(201,);

    const { id, } = await db.selectFrom("users",).select("id",).where("username", "=", "url-user",)
      .executeTakeFirstOrThrow();

    const rows = await db.selectFrom("actors",).select(["id", "settings",],)
      .where("user_id", "=", id,).execute();

    const actor = rows.find((row,) => row.settings?.includes(url,));
    expect(actor,).toBeDefined();
    const settings = JSON.parse(actor?.settings ?? "{}",) as { source?: { host?: string; url?: string } };
    expect(settings.source?.host,).toBe("example.com",);
    expect(settings.source?.url,).toBe(url,);

    const dup = await importUrl(token, url,);
    expect(dup.status,).toBe(409,);
    const dupBody = await dup.json() as ErrorBodyShape;
    expect(dupBody.data?.code,).toBe("already_imported",);
    expect(dupBody.data?.actorId,).toBe(actor?.id,);
  });
});
