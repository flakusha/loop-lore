// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route tests for the guarded VN questions endpoints under `/api/v1`.
 *
 * Mirrors vn-choices.test.ts. The IDOR properties asserted here are the point:
 * a non-participant is told not_found (not forbidden, which would confirm the
 * chat exists), and a question id belonging to ANOTHER chat is rejected
 * rather than answered.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { Config, } from "../../config/schema";
import { createConfigSchema, } from "../../config/schema-class";
import type { DB, } from "../../db/schema";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertModerationActions,
  insertUsers,
  insertVnQuestions,
} from "../../test-utils/insert-helpers";
import { chatsRoutes, } from "./index";
import { guardVnChat, parseVnSceneIndex, type VnCtx, } from "./vn-questions";

const OWNER_ID = randomUUID();
const PARTICIPANT_ID = randomUUID();
const OUTSIDER_ID = randomUUID();
const CHAT_ID = randomUUID();
const OTHER_CHAT_ID = randomUUID();

/** Build chatsRoutes with the v1 prefix (FE contract) under a test auth derive. */
function makeApp(db: Kysely<DB>, userId: string, userRole = "member",) {
  const config = createConfigSchema().defaults as Config;
  return new Elysia()
    .derive(() => ({ userId, userRole, }))
    .use(chatsRoutes({ database: db, config, }, "/api/v1",),);
}

const OPTIONS_JSON = JSON.stringify([
  { id: "o1", text: "I opened it", emotion_modifier: 5, relationship_modifier: 10, },
  { id: "o2", text: "Someone else did", emotion_modifier: -5, relationship_modifier: -10, },
],);

/** Ids of the two seeded questions, populated by seed(). */
interface SeededIds {
  mine: string;
  other: string;
}

/**
 * Seed owner + participant + outsider users/actors, an owner-owned chat with
 * the participant added, a second chat owned by the participant, and one
 * available question per chat at scene 0.
 * @param db
 * @param questionIds
 */
async function seed(db: Kysely<DB>, questionIds: SeededIds,): Promise<void> {
  await insertUsers(db, `owner-${OWNER_ID}`, "Owner", { id: OWNER_ID, } as never,);
  await insertActors(db, "Owner", { id: OWNER_ID, user_id: OWNER_ID, owner_id: OWNER_ID, } as never,);
  await insertUsers(db, `participant-${PARTICIPANT_ID}`, "Participant", { id: PARTICIPANT_ID, } as never,);
  await insertActors(
    db,
    "Participant",
    { id: PARTICIPANT_ID, user_id: PARTICIPANT_ID, owner_id: PARTICIPANT_ID, } as never,
  );

  await insertUsers(db, `outsider-${OUTSIDER_ID}`, "Outsider", { id: OUTSIDER_ID, } as never,);
  await insertActors(db, "Outsider", { id: OUTSIDER_ID, user_id: OUTSIDER_ID, owner_id: OUTSIDER_ID, } as never,);

  await insertChats(db, "VN Chat", OWNER_ID, {
    id: CHAT_ID,
    type: "group",
    mode: "vn",
  } as never,);

  await insertChatParticipants(db, CHAT_ID, PARTICIPANT_ID, {} as never,);

  await insertChats(db, "Other Chat", PARTICIPANT_ID, {
    id: OTHER_CHAT_ID,
    type: "group",
    mode: "vn",
  } as never,);

  questionIds.mine = await insertVnQuestions(db, CHAT_ID, 0, "Who opened the door?", new Date().toISOString(), {
    speaker_id: "Ada",
    options: OPTIONS_JSON,
    relationship_impact: JSON.stringify({ ada: 10, },),
    mood_impact: JSON.stringify({ wary: 5, },),
    status: "available",
  },);

  questionIds.other = await insertVnQuestions(db, OTHER_CHAT_ID, 0, "Belongs elsewhere", new Date().toISOString(), {
    options: OPTIONS_JSON,
    status: "available",
  },);
}

/** Fresh id bag for each test. */
function ids(): SeededIds {
  return { mine: "", other: "", };
}

describe("guarded VN questions routes under /api/v1", () => {
  test("participant lists questions at GET /api/v1/chats/:id/vn-questions", async () => {
    const { db, } = await createTestDb();
    const questionIds = ids();
    await seed(db, questionIds,);

    const app = makeApp(db, PARTICIPANT_ID,);
    const res = await app.handle(
      new Request(`http://localhost/api/v1/chats/${CHAT_ID}/vn-questions?sceneIndex=0`,),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      questions: {
        id: string;
        question_text: string;
        speaker_id: string | null;
        scene_index: number;
        status: string;
        relationship_impact: Record<string, number>;
        options: { id: string; text: string; relationship_modifier: number }[];
      }[];
    };

    expect(Array.isArray(body.questions,),).toBe(true,);
    expect(body.questions,).toHaveLength(1,);
    expect(body.questions[0]!.id,).toBe(questionIds.mine,);
    expect(body.questions[0]!.question_text,).toBe("Who opened the door?",);
    expect(body.questions[0]!.speaker_id,).toBe("Ada",);
    expect(body.questions[0]!.scene_index,).toBe(0,);
    expect(body.questions[0]!.status,).toBe("available",);
    // Impacts are returned (choices-system parity) rather than written back.
    expect(body.questions[0]!.relationship_impact,).toEqual({ ada: 10, },);
    // Options are parsed from JSON into typed objects.
    expect(body.questions[0]!.options.map((o,) => o.id),).toEqual(["o1", "o2",],);
    expect(body.questions[0]!.options[0]!.relationship_modifier,).toBe(10,);

    await db.destroy();
  });

  test("non-ok sceneIndex is a 400", async () => {
    const { db, } = await createTestDb();
    await seed(db, ids(),);

    const app = makeApp(db, PARTICIPANT_ID,);
    const res = await app.handle(
      new Request(`http://localhost/api/v1/chats/${CHAT_ID}/vn-questions?sceneIndex=-1`,),
    );

    expect(res.status,).toBe(400,);
    await db.destroy();
  });

  test("non-participant receives 404 (chat not found), not 403", async () => {
    const { db, } = await createTestDb();
    await seed(db, ids(),);

    const app = makeApp(db, OUTSIDER_ID,);
    const res = await app.handle(
      new Request(`http://localhost/api/v1/chats/${CHAT_ID}/vn-questions?sceneIndex=0`,),
    );

    expect(res.status,).toBe(404,);
    await db.destroy();
  });

  test("non-participant cannot answer a question (404, not 403)", async () => {
    const { db, } = await createTestDb();
    const questionIds = ids();
    await seed(db, questionIds,);

    const app = makeApp(db, OUTSIDER_ID,);
    const res = await app.handle(
      new Request(`http://localhost/api/v1/chats/${CHAT_ID}/vn-questions/${questionIds.mine}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ optionId: "o1", },),
      },),
    );

    expect(res.status,).toBe(404,);
    await db.destroy();
  });

  test("participant answers a question; the row records the choice", async () => {
    const { db, } = await createTestDb();
    const questionIds = ids();
    await seed(db, questionIds,);

    const app = makeApp(db, PARTICIPANT_ID,);
    const res = await app.handle(
      new Request(`http://localhost/api/v1/chats/${CHAT_ID}/vn-questions/${questionIds.mine}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ optionId: "o2", },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      question: { status: string; selected_option_id: string; answered_at: string | null };
      option: { id: string };
      nextSceneId: string | null;
      relationshipImpact: Record<string, number>;
      moodImpact: Record<string, number>;
    };

    expect(body.question.status,).toBe("answered",);
    expect(body.question.selected_option_id,).toBe("o2",);
    expect(body.question.answered_at,).not.toBeNull();
    expect(body.option.id,).toBe("o2",);
    // Folded maps: option o2 carries relationship_modifier -10 and
    // emotion_modifier -5. Modifiers fold under the canonical dimension key
    // (standing/happiness), alongside any non-canonical base keys.
    expect(body.relationshipImpact,).toEqual({ ada: 10, standing: -10, },);
    expect(body.moodImpact,).toEqual({ wary: 5, happiness: -5, },);

    // Answered questions drop out of the scene listing.
    const listRes = await app.handle(
      new Request(`http://localhost/api/v1/chats/${CHAT_ID}/vn-questions?sceneIndex=0`,),
    );

    const list = await listRes.json() as { questions: unknown[] };

    expect(list.questions,).toHaveLength(0,);

    await db.destroy();
  });

  test("a cross-chat question id is rejected (404) and stays available", async () => {
    const { db, } = await createTestDb();
    const questionIds = ids();
    await seed(db, questionIds,);

    // The participant owns OTHER_CHAT_ID but not CHAT_ID's question.
    const app = makeApp(db, PARTICIPANT_ID,);
    const res = await app.handle(
      new Request(`http://localhost/api/v1/chats/${OTHER_CHAT_ID}/vn-questions/${questionIds.mine}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ optionId: "o1", },),
      },),
    );

    expect(res.status,).toBe(404,);

    const row = await db
      .selectFrom("vn_questions",)
      .select(["status", "selected_option_id",],)
      .where("id", "=", questionIds.mine,)
      .executeTakeFirstOrThrow();

    expect(row.status,).toBe("available",);
    expect(row.selected_option_id,).toBeNull();

    await db.destroy();
  });

  test("an unknown option id is a 400 and records nothing", async () => {
    const { db, } = await createTestDb();
    const questionIds = ids();
    await seed(db, questionIds,);

    const app = makeApp(db, PARTICIPANT_ID,);
    const res = await app.handle(
      new Request(`http://localhost/api/v1/chats/${CHAT_ID}/vn-questions/${questionIds.mine}/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ optionId: "no-such-option", },),
      },),
    );

    expect(res.status,).toBe(400,);

    const row = await db
      .selectFrom("vn_questions",)
      .select("status",)
      .where("id", "=", questionIds.mine,)
      .executeTakeFirstOrThrow();

    expect(row.status,).toBe("available",);

    await db.destroy();
  });

  test("answering twice is rejected with 400", async () => {
    const { db, } = await createTestDb();
    const questionIds = ids();
    await seed(db, questionIds,);

    const app = makeApp(db, PARTICIPANT_ID,);
    const url = `http://localhost/api/v1/chats/${CHAT_ID}/vn-questions/${questionIds.mine}/answer`;
    const post = () =>
      app.handle(
        new Request(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ optionId: "o1", },),
        },),
      );

    expect((await post()).status,).toBe(200,);
    expect((await post()).status,).toBe(400,);

    await db.destroy();
  });

  // The sequential test above passes even with an unguarded UPDATE, because
  // awaiting serially means the second call observes the first one's write.
  // Firing both at once is what exposes a missing status predicate: both used
  // to return 200 while the row silently kept only the second option.
  test("two concurrent answers yield exactly one success", async () => {
    const { db, } = await createTestDb();
    const questionIds = ids();
    await seed(db, questionIds,);

    const app = makeApp(db, PARTICIPANT_ID,);
    const url = `http://localhost/api/v1/chats/${CHAT_ID}/vn-questions/${questionIds.mine}/answer`;
    const post = (optionId: string,) =>
      app.handle(
        new Request(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ optionId, },),
        },),
      );

    const [resA, resB,] = await Promise.all([post("o1",), post("o2",),],);

    const statuses = [resA.status, resB.status,].sort();
    expect(statuses,).toEqual([200, 400,],);

    const winner = resA.status === 200 ? await resA.json() : await resB.json();
    const row = await db
      .selectFrom("vn_questions",)
      .select(["status", "selected_option_id",],)
      .where("id", "=", questionIds.mine,)
      .executeTakeFirstOrThrow();

    expect(row.status,).toBe("answered",);
    // The stored option must be the one the 200 actually reported, not the
    // loser's — that divergence is the bug this test exists to catch.
    expect(row.selected_option_id,).toBe((winner as { option: { id: string } }).option.id,);

    await db.destroy();
  });

  // The frontend branches on `locationId` to PUT the player into the new place.
  // If the route stops returning it that branch dies silently, so pin the
  // contract in both directions here.
  test("the answer returns the option's consequence location", async () => {
    const { db, } = await createTestDb();
    const questionIds = ids();
    await seed(db, questionIds,);

    await db
      .updateTable("vn_questions",)
      .set({
        options: JSON.stringify([
          { id: "o1", text: "Go with her", consequence: { location: "loc-42", }, },
        ],),
      },)
      .where("id", "=", questionIds.mine,)
      .execute();

    const app = makeApp(db, PARTICIPANT_ID,);
    const res = await app.handle(
      new Request(
        `http://localhost/api/v1/chats/${CHAT_ID}/vn-questions/${questionIds.mine}/answer`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ optionId: "o1", },),
        },
      ),
    );

    expect(res.status,).toBe(200,);
    expect((await res.json() as { locationId?: string }).locationId,).toBe("loc-42",);

    await db.destroy();
  });

  test("the answer omits locationId when no consequence carries one", async () => {
    const { db, } = await createTestDb();
    const questionIds = ids();
    await seed(db, questionIds,);

    const app = makeApp(db, PARTICIPANT_ID,);
    const res = await app.handle(
      new Request(
        `http://localhost/api/v1/chats/${CHAT_ID}/vn-questions/${questionIds.mine}/answer`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ optionId: "o1", },),
        },
      ),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { locationId?: string };
    expect(body.locationId ?? null,).toBeNull();

    await db.destroy();
  });
});

/**
 * Seed a PUBLIC VN chat with owner, participant, unowned outsider and a
 * character participant so denied writes can be checked for side effects.
 */
async function seedPublicQuestions(db: Kysely<DB>,) {
  const ownerId = randomUUID();
  const participantId = randomUUID();
  const outsiderId = randomUUID();
  const chatId = randomUUID();

  await insertUsers(db, `pub-owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
  await insertActors(db, "Owner", { id: ownerId, user_id: ownerId, owner_id: ownerId, } as never,);
  await insertUsers(db, `pub-part-${participantId}`, "Participant", { id: participantId, } as never,);
  await insertActors(
    db,
    "Participant",
    { id: participantId, user_id: participantId, owner_id: participantId, } as never,
  );

  await insertUsers(db, `pub-outsider-${outsiderId}`, "Outsider", { id: outsiderId, } as never,);
  await insertActors(db, "Outsider", { id: outsiderId, user_id: outsiderId, owner_id: outsiderId, } as never,);

  await insertChats(db, "Public VN Chat", ownerId, {
    id: chatId,
    type: "group",
    mode: "vn",
    visibility: "public",
  } as never,);

  await insertChatParticipants(db, chatId, participantId, {} as never,);

  // Character participant so a permitted write would apply impacts and the
  // denial tests can prove nothing reached character_mood/relationships.
  const characterId = await insertActors(db, "Mira", { actor_type: "character", } as never,);
  await insertChatParticipants(db, chatId, characterId, {} as never,);

  const questionId = await insertVnQuestions(db, chatId, 0, "Who opened the door?", new Date().toISOString(), {
    speaker_id: "Ada",
    options: OPTIONS_JSON,
    relationship_impact: JSON.stringify({ ada: 10, },),
    mood_impact: JSON.stringify({ wary: 5, },),
    status: "available",
  },);

  return { ownerId, participantId, outsiderId, chatId, questionId, };
}

describe("VN question write gate on a public chat", () => {
  test("an unowned outsider cannot answer: 404, row unchanged, no impacts applied", async () => {
    const { db, } = await createTestDb();
    const s = await seedPublicQuestions(db,);

    const res = await makeApp(db, s.outsiderId,).handle(
      new Request(
        `http://localhost/api/v1/chats/${s.chatId}/vn-questions/${s.questionId}/answer`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ optionId: "o1", },),
        },
      ),
    );

    expect(res.status,).toBe(404,);
    const body = await res.json() as { error: string };
    expect(body.error,).toBe("Chat not found",);

    const row = await db.selectFrom("vn_questions",)
      .select(["status", "selected_option_id", "answered_at",],)
      .where("id", "=", s.questionId,)
      .executeTakeFirstOrThrow();

    expect(row.status,).toBe("available",);
    expect(row.selected_option_id,).toBeNull();
    expect(row.answered_at,).toBeNull();
    expect(await db.selectFrom("character_mood",).selectAll().execute(),).toHaveLength(0,);
    expect(await db.selectFrom("character_relationships",).selectAll().execute(),).toHaveLength(0,);

    await db.destroy();
  });

  test("an unowned outsider cannot dismiss a question: 404, row unchanged", async () => {
    const { db, } = await createTestDb();
    const s = await seedPublicQuestions(db,);

    const res = await makeApp(db, s.outsiderId,).handle(
      new Request(
        `http://localhost/api/v1/chats/${s.chatId}/vn-questions/${s.questionId}/dismiss`,
        { method: "POST", },
      ),
    );

    expect(res.status,).toBe(404,);
    const body = await res.json() as { error: string };
    expect(body.error,).toBe("Chat not found",);

    const row = await db.selectFrom("vn_questions",)
      .select(["status",],)
      .where("id", "=", s.questionId,)
      .executeTakeFirstOrThrow();

    expect(row.status,).toBe("available",);

    await db.destroy();
  });

  test("a public-chat reader can still list questions (read stays read-level)", async () => {
    const { db, } = await createTestDb();
    const s = await seedPublicQuestions(db,);

    const res = await makeApp(db, s.outsiderId,).handle(
      new Request(`http://localhost/api/v1/chats/${s.chatId}/vn-questions?sceneIndex=0`,),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { questions: unknown[] };
    expect(body.questions,).toHaveLength(1,);

    await db.destroy();
  });

  test("a participant can still answer a question on a public chat", async () => {
    const { db, } = await createTestDb();
    const s = await seedPublicQuestions(db,);

    const res = await makeApp(db, s.participantId,).handle(
      new Request(
        `http://localhost/api/v1/chats/${s.chatId}/vn-questions/${s.questionId}/answer`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ optionId: "o1", },),
        },
      ),
    );

    expect(res.status,).toBe(200,);
    const row = await db.selectFrom("vn_questions",)
      .select(["status",],)
      .where("id", "=", s.questionId,)
      .executeTakeFirstOrThrow();

    expect(row.status,).toBe("answered",);

    await db.destroy();
  });

  test("the chat owner can still dismiss a question on a public chat", async () => {
    const { db, } = await createTestDb();
    const s = await seedPublicQuestions(db,);

    const res = await makeApp(db, s.ownerId,).handle(
      new Request(
        `http://localhost/api/v1/chats/${s.chatId}/vn-questions/${s.questionId}/dismiss`,
        { method: "POST", },
      ),
    );

    expect(res.status,).toBe(200,);
    const row = await db.selectFrom("vn_questions",)
      .select(["status",],)
      .where("id", "=", s.questionId,)
      .executeTakeFirstOrThrow();

    expect(row.status,).toBe("dismissed",);

    await db.destroy();
  });

  test("an admin.chat holder who is not a member can still answer", async () => {
    const { db, } = await createTestDb();
    const s = await seedPublicQuestions(db,);

    const res = await makeApp(db, s.outsiderId, "admin",).handle(
      new Request(
        `http://localhost/api/v1/chats/${s.chatId}/vn-questions/${s.questionId}/answer`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ optionId: "o1", },),
        },
      ),
    );

    expect(res.status,).toBe(200,);
    const row = await db.selectFrom("vn_questions",)
      .select(["status",],)
      .where("id", "=", s.questionId,)
      .executeTakeFirstOrThrow();

    expect(row.status,).toBe("answered",);

    await db.destroy();
  });
});

/**
 * Direct unit tests for the shared VN guards: `guardVnChat` (requireUserId
 * short-circuit + checkChatAccess mapping) and `parseVnSceneIndex`
 * (non-negative integer or 400). Complements the route-level tests above
 * by pinning the exact refusal reasons of the helper itself.
 */

function vnCtx(userId: string | null, chatId: string, userRole?: string | null, sceneIndex?: unknown,): VnCtx {
  return {
    userId,
    userRole: userRole ?? null,
    params: { id: chatId, },
    query: { sceneIndex, },
  } as unknown as VnCtx;
}

describe("guardVnChat", () => {
  let db: Kysely<DB>;
  let sqlite: TestDb["sqlite"];
  let ownerId: string;
  let participantId: string;
  let outsiderId: string;
  let privateChatId: string;
  let publicChatId: string;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    ownerId = randomUUID();
    participantId = randomUUID();
    outsiderId = randomUUID();
    await insertUsers(db, "vn-owner", "Owner", { id: ownerId, } as never,);
    await insertUsers(db, "vn-participant", "Participant", { id: participantId, } as never,);
    await insertUsers(db, "vn-outsider", "Outsider", { id: outsiderId, } as never,);
    // chat_participants.actor_id is an FK into actors, so every chat member
    // needs a same-id actor row (mirrors the seed() helper above).
    await insertActors(db, "Owner Actor", { id: ownerId, user_id: ownerId, owner_id: ownerId, } as never,);
    await insertActors(
      db,
      "Participant Actor",
      { id: participantId, user_id: participantId, owner_id: ownerId, } as never,
    );

    await insertActors(db, "Outsider Actor", { id: outsiderId, user_id: outsiderId, owner_id: outsiderId, } as never,);

    privateChatId = await insertChats(db, "Private chat", ownerId, { visibility: "private", },);
    publicChatId = await insertChats(db, "Public chat", ownerId, { visibility: "public", },);
    await insertChatParticipants(db, privateChatId, participantId,);
  },);

  afterAll(async () => {
    await sqlite.close();
  },);

  test("a missing userId short-circuits with the 401 response", async () => {
    const result = await guardVnChat(db, vnCtx(null, privateChatId,),);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.response.status,).toBe(401,); }
  });

  test("a participant passes through with their identity and chat id", async () => {
    const result = await guardVnChat(db, vnCtx(participantId, privateChatId, "member",),);
    expect(result,).toEqual({ ok: true, userId: participantId, chatId: privateChatId, },);
  });

  test("the chat creator passes through", async () => {
    const result = await guardVnChat(db, vnCtx(ownerId, privateChatId, "member",),);
    expect(result.ok,).toBe(true,);
  });

  test("an unknown chat id maps to the not_found 404 response", async () => {
    const result = await guardVnChat(db, vnCtx(outsiderId, randomUUID(), "member",),);
    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.response.status,).toBe(404,);
      const body = await result.response.json() as { error: string };
      expect(body.error,).toBe("Chat not found",);
    }
  });

  test("an outsider on a private chat reads as not_found, not forbidden", async () => {
    const result = await guardVnChat(db, vnCtx(outsiderId, privateChatId, "member",),);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.response.status,).toBe(404,); }
  });

  test("an outsider on a public chat passes without membership", async () => {
    const result = await guardVnChat(db, vnCtx(outsiderId, publicChatId, "member",),);
    expect(result.ok,).toBe(true,);
  });

  test("a banned participant is refused with the forbidden 403", async () => {
    const bannedId = randomUUID();
    await insertUsers(db, "vn-banned", "Banned", { id: bannedId, } as never,);
    await insertActors(db, "Banned Actor", { id: bannedId, user_id: bannedId, owner_id: bannedId, } as never,);
    await insertChatParticipants(db, publicChatId, bannedId,);
    await insertModerationActions(db, "ban", bannedId, ownerId, "spam", "chat", {
      scope_id: publicChatId,
    },);

    const result = await guardVnChat(db, vnCtx(bannedId, publicChatId, "member",),);
    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.response.status,).toBe(403,);
      const body = await result.response.json() as { error: string };
      expect(body.error,).toBe("User is banned",);
    }
  });
});

describe("parseVnSceneIndex", () => {
  test("accepts non-negative integer strings, including 0 and empty-string 0", () => {
    for (const [raw, expected,] of [["0", 0,], ["3", 3,], ["", 0,], [" 2 ", 2,], ["1e2", 100,],] as const) {
      const result = parseVnSceneIndex(vnCtx("u", "c", undefined, raw,),);
      expect(result,).toEqual({ ok: true, sceneIndex: expected, },);
    }
  });

  test("rejects non-numeric, fractional, negative and absent values with the 400", async () => {
    for (const raw of ["1abc", "1.5", "-1", "abc", undefined, "NaN", "Infinity",]) {
      const result = parseVnSceneIndex(vnCtx("u", "c", undefined, raw,),);
      expect(result.ok,).toBe(false,);
      if (!result.ok) {
        expect(result.response.status,).toBe(400,);
        const body = await result.response.json() as { error: string };
        expect(body.error,).toBe("sceneIndex must be a non-negative integer",);
      }
    }
  });
});
