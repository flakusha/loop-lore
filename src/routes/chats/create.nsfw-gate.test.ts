// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression: `POST /api/chats` NSFW participant gate
 * (`checkNsfwAccessForParticipants`).
 *
 * A caller who fails the NSFW gate must NOT be able to attach an NSFW-rated
 * actor as a chat participant (the creation is refused 403 and no chat row is
 * written); the same caller can still create SFW-only chats, and a caller who
 * passes the gate can attach NSFW-rated participants.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { NsfwSection, } from "../../config/sections";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { resetNsfwRuntimeConfig, } from "../../nsfw/runtime-config";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertUsers, } from "../../test-utils/insert-helpers";
import { chatsRoutes, } from "./index";

const USER = "gate-chat-user";
const NSFW_ACTOR = "gate-chat-nsfw-actor";
const SFW_ACTOR = "gate-chat-sfw-actor";

let db: Kysely<DB>;

/**
 * @param allowNsfw file-config branch under test
 */
function makeConfig(allowNsfw: boolean,): Config {
  return {
    assistant: { enabled: false, },
    encryption: { compressThreshold: 1024, compressAlgorithm: "gzip", },
    generation: { providers: { openaiCompatible: [], }, defaultProvider: null, },
    nsfw: new NsfwSection({ allowNsfw, },),
  } as unknown as Config;
}

/**
 * @param userId
 * @param allowNsfw
 */
function makeApp(userId: string | null, allowNsfw: boolean,) {
  return new Elysia({ name: "test-chats-nsfw-gate", },)
    .derive({ as: "scoped", }, () => ({ userId, userRole: "user", }),)
    .use(chatsRoutes({ database: db, config: makeConfig(allowNsfw,), },),);
}

/**
 * @param app
 * @param body
 */
async function postChat(
  app: { handle(request: Request,): Promise<Response> },
  body: Record<string, unknown>,
): Promise<Response> {
  return await app.handle(
    new Request("http://localhost/api/chats", {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

/**
 * @param name
 */
async function chatRowExists(name: string,): Promise<boolean> {
  const row = await db.selectFrom("chats",).select("id",).where("name", "=", name,).executeTakeFirst();
  return row !== undefined;
}

describe("chats/create — NSFW participant gate", () => {
  beforeEach(async () => {
    createLogger({ level: "warn", },);
    resetNsfwRuntimeConfig();
    ({ db, } = await createTestDb());
    await insertUsers(db, USER, "Gate Chat User", {
      id: USER as never,
      birth_date: "1990-01-01",
      age_gate_accepted_at: "2026-01-01T00:00:00Z",
    },);
    // The creator's own actor row (same id as the user) is required by the
    // creation flow — without it the handler 500s after the gate.

    await insertActors(db, "Gate Chat Creator", {
      id: USER as never,
      user_id: USER,
      owner_id: USER,
    },);

    await insertActors(db, "Gate Chat NSFW Actor", {
      id: NSFW_ACTOR as never,
      user_id: USER,
      owner_id: USER,
      content_rating: "nsfw_mild" as never,
    },);

    await insertActors(db, "Gate Chat SFW Actor", {
      id: SFW_ACTOR as never,
      user_id: USER,
      owner_id: USER,
      content_rating: "sfw" as never,
    },);
  },);

  afterEach(async () => {
    resetNsfwRuntimeConfig();
    await db.destroy();
  },);

  test("gated caller + NSFW-rated participant → 403, no chat row", async () => {
    const res = await postChat(makeApp(USER, false,), {
      name: "Gate NSFW denied",
      participantIds: [NSFW_ACTOR,],
    },);

    expect(res.status,).toBe(403,);
    expect(await res.text(),).toContain("NSFW access denied",);
    expect(await chatRowExists("Gate NSFW denied",),).toBe(false,);
  });

  test("gated caller + SFW-only participants → chat is created", async () => {
    const res = await postChat(makeApp(USER, false,), {
      name: "Gate SFW allowed",
      participantIds: [SFW_ACTOR,],
    },);

    expect(res.status,).toBe(201,);
    expect(await chatRowExists("Gate SFW allowed",),).toBe(true,);
  });

  test("allowed caller + NSFW-rated participant → chat is created", async () => {
    const res = await postChat(makeApp(USER, true,), {
      name: "Allowed NSFW participant",
      participantIds: [NSFW_ACTOR,],
    },);

    expect(res.status,).toBe(201,);
    expect(await chatRowExists("Allowed NSFW participant",),).toBe(true,);
  });

  test("gated caller with no participants → chat is created (gate is participant-scoped)", async () => {
    const res = await postChat(makeApp(USER, false,), { name: "Gate no participants", },);

    expect(res.status,).toBe(201,);
    expect(await chatRowExists("Gate no participants",),).toBe(true,);
  });
});
