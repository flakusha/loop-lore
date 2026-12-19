// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the shared chats manager guard: owner allowed, admin bypass,
 * outsider (non-owner non-admin) denied with the same 404 the routes answer.
 */
import { afterAll, describe, expect, test, } from "bun:test";
import { randomUUID, } from "node:crypto";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import { requireChatManager, } from "./chat-manager-guard";

const OWNER_ID = randomUUID();
const ADMIN_ID = randomUUID();
const OUTSIDER_ID = randomUUID();
const CHAT_ID = randomUUID();

const fixtures: TestDb[] = [];

/** Create one isolated test DB, remembered for the file teardown. */
async function freshDb(): Promise<TestDb> {
  const fixture = await createTestDb();
  fixtures.push(fixture,);
  return fixture;
}

afterAll(async () => {
  for (const fixture of fixtures) {
    await destroyTestDb(fixture,);
  }
},);

describe("requireChatManager", () => {
  test("null when the caller owns the chat", async () => {
    const { db, } = await freshDb();
    await insertUsers(db, `owner-${OWNER_ID}`, "Owner", { id: OWNER_ID, } as never,);
    await insertChats(db, "Party", OWNER_ID, { id: CHAT_ID, } as never,);

    const denied = await requireChatManager(db, CHAT_ID, OWNER_ID, "user",);
    expect(denied,).toBeNull();
  });

  test("404 Response for a non-owner non-admin", async () => {
    const { db, } = await freshDb();
    await insertUsers(db, `owner-${OWNER_ID}`, "Owner", { id: OWNER_ID, } as never,);
    await insertUsers(db, `out-${OUTSIDER_ID}`, "Outsider", { id: OUTSIDER_ID, } as never,);
    await insertChats(db, "Party", OWNER_ID, { id: CHAT_ID, } as never,);

    const denied = await requireChatManager(db, CHAT_ID, OUTSIDER_ID, "user",);
    expect(denied,).not.toBeNull();
    expect(denied?.status,).toBe(404,);
  });

  test("null on the admin.chat role bypass", async () => {
    const { db, } = await freshDb();
    await insertUsers(db, `owner-${OWNER_ID}`, "Owner", { id: OWNER_ID, } as never,);
    await insertUsers(db, `adm-${ADMIN_ID}`, "Admin", { id: ADMIN_ID, role: "admin", } as never,);
    await insertChats(db, "Party", OWNER_ID, { id: CHAT_ID, } as never,);

    const denied = await requireChatManager(db, CHAT_ID, ADMIN_ID, "admin",);
    expect(denied,).toBeNull();
  });

  test("404 Response for an unknown chat id", async () => {
    const { db, } = await freshDb();
    const denied = await requireChatManager(db, randomUUID(), OWNER_ID, "user",);
    expect(denied?.status,).toBe(404,);
  });
});
