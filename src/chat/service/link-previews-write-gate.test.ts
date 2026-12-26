// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Link-preview unfurl WRITE gate (C21): unfurl requires participant-level
 * access (gate sits before cache lookup, fetch, and cache write).
 */
import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import { type Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { unfurlLinkPreview, } from "./link-previews";

let dbHandle: TestDb;
let database: Kysely<DB>;
let ownerId: string;
let memberId: string;
let strangerId: string;
let adminId: string;
let chatId: string;

const OG_HTML =
  `<!doctype html><html><head><meta property="og:title" content="Example Page"><title>Fallback</title></head><body></body></html>`;

let fetchCalls: string[] = [];
const realFetch = globalThis.fetch;

function mockFetch(): void {
  fetchCalls = [];
  const stub = async (input: string | URL | Request,): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    fetchCalls.push(url,);
    return new Response(OG_HTML, { status: 200, headers: { "content-type": "text/html", }, },);
  };

  globalThis.fetch = stub as unknown as typeof fetch;
}

async function seedUser(label: string,): Promise<string> {
  const id = randomUUID();
  await insertUsers(database, `${label}-${id}`, label, { id, } as never,);
  await insertActors(database, label, { id, user_id: id, owner_id: id, } as never,);
  return id;
}

beforeAll(async () => {
  createLogger({ level: "error", },);
  dbHandle = await createTestDb();
  database = dbHandle.db;
  ownerId = await seedUser("Owner",);
  memberId = await seedUser("Member",);
  strangerId = await seedUser("Stranger",);
  adminId = await seedUser("Admin",);
  chatId = randomUUID();
  await insertChats(database, "Public Preview Chat", ownerId, { id: chatId, visibility: "public", } as never,);
  await insertChatParticipants(database, chatId, ownerId, { role_in_chat: "owner", } as never,);
  await insertChatParticipants(database, chatId, memberId, { role_in_chat: "member", } as never,);
},);

afterAll(async () => {
  globalThis.fetch = realFetch;
  if (dbHandle?.sqlite) { dbHandle.sqlite.close(); }
},);

async function cacheRows(url: string,): Promise<number> {
  const rows = await database.selectFrom("link_previews",).select("id",).where("url", "=", url,).execute();
  return rows.length;
}

describe("unfurlLinkPreview write gate (C21)", () => {
  it("stranger on a public chat is denied: no fetch, no cache row", async () => {
    mockFetch();
    const url = "https://example.com/stranger-denied";
    const result = await unfurlLinkPreview({ database, chatId, userId: strangerId, userRole: null, url, },);
    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("not_found",);
    expect(fetchCalls,).toHaveLength(0,);
    expect(await cacheRows(url,),).toBe(0,);
  });

  it("participant unfurls successfully (fetch + cache row)", async () => {
    mockFetch();
    const url = "https://example.com/member-ok";
    const result = await unfurlLinkPreview({ database, chatId, userId: memberId, userRole: null, url, },);
    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.preview.title,).toBe("Example Page",);
    expect(fetchCalls,).toHaveLength(1,);
    expect(await cacheRows(url,),).toBe(1,);
  });

  it("stranger is denied even on a cache hit (gate precedes cache lookup)", async () => {
    mockFetch();
    const url = "https://example.com/member-ok";
    const result = await unfurlLinkPreview({ database, chatId, userId: strangerId, userRole: null, url, },);
    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error.code,).toBe("not_found",);
    expect(fetchCalls,).toHaveLength(0,);
  });

  it("admin.chat role unfurls as a non-member", async () => {
    mockFetch();
    const url = "https://example.com/admin-ok";
    const result = await unfurlLinkPreview({ database, chatId, userId: adminId, userRole: "admin", url, },);
    expect(result.ok,).toBe(true,);
  });
});
