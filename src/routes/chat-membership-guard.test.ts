// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { insertActors, insertChatParticipants, insertChats, insertUsers, } from "../test-utils/insert-helpers";
import { checkChatMembership, } from "./chat-membership-guard";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const PARTICIPANT_ID = "22222222-2222-4222-8222-222222222222";
const STRANGER_ID = "33333333-3333-4333-8333-333333333333";
const ADMIN_ID = "44444444-4444-4444-8444-444444444444";
const PUBLIC_CHAT_ID = "55555555-5555-4555-8555-555555555555";
const UNKNOWN_CHAT_ID = "99999999-9999-4999-8999-999999999999";

const NOT_FOUND = { ok: false, error: { code: "not_found", message: "Chat not found", }, } as const;

describe("checkChatMembership", () => {
  let db: Kysely<DB>;
  let sqlite: TestDb["sqlite"];

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());

    for (
      const [id, name,] of [
        [OWNER_ID, "Owner",],
        [PARTICIPANT_ID, "Participant",],
        [STRANGER_ID, "Stranger",],
        [ADMIN_ID, "Admin",],
      ] as const
    ) {
      await insertUsers(db, `member-${id}`, name, { id, } as never,);
      await insertActors(db, `${name} Actor`, { id, user_id: id, owner_id: id, } as never,);
    }

    await insertChats(db, "Public Chat", OWNER_ID, { id: PUBLIC_CHAT_ID, visibility: "public", } as never,);
    await insertChatParticipants(db, PUBLIC_CHAT_ID, PARTICIPANT_ID,);
  },);

  afterAll(async () => {
    await destroyTestDb({ db, sqlite, },);
  },);

  test("a stranger on a public chat is refused with not_found", async () => {
    const result = await checkChatMembership(db, PUBLIC_CHAT_ID, STRANGER_ID, "user",);

    expect(result,).toEqual(NOT_FOUND,);
  });

  test("a chat participant is allowed", async () => {
    const result = await checkChatMembership(db, PUBLIC_CHAT_ID, PARTICIPANT_ID, "user",);

    expect(result,).toEqual({ ok: true, },);
  });

  test("a chat owner is allowed", async () => {
    const result = await checkChatMembership(db, PUBLIC_CHAT_ID, OWNER_ID, "user",);

    expect(result,).toEqual({ ok: true, },);
  });

  test("an admin.chat holder is allowed without membership", async () => {
    const result = await checkChatMembership(db, PUBLIC_CHAT_ID, ADMIN_ID, "admin",);

    expect(result,).toEqual({ ok: true, },);
  });

  test("an unknown chat id is refused with not_found", async () => {
    const result = await checkChatMembership(db, UNKNOWN_CHAT_ID, STRANGER_ID, "user",);

    expect(result,).toEqual(NOT_FOUND,);
  });
});
