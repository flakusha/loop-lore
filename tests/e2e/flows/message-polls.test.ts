// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * E2E: Message Poll Flows
 *
 * Covers the full HTTP + SQLite lifecycle of message polls (single-choice
 * vote/switch atomicity, concurrent single-choice votes, multi-choice
 * idempotency, close, validation, and access control).
 */

import { ChatVisibility, MessageRole, } from "@/db/enums";
import { type DB, } from "@/db/schema";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertMessages,
} from "@/test-utils/insert-helpers";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { type ApiClient, createClient, } from "../helpers/client";
import { SEED, seedUsers, } from "../helpers/seed";
import { createTestServer, type TestServer, } from "../helpers/server";

/** Password is "password" — same bcrypt hash as the seed users. */
const PASSWORD_HASH = "$2b$04$anSd/tkwm/jhqfjGUZOdkurfsavDtfDeUM7dwdc/MQY.4upTC8ikG";

const PARTICIPANT = {
  id: "b0000001-0000-4000-a000-000000000001",
  username: "e2eparticipant",
};

const OUTSIDER = {
  id: "b0000002-0000-4000-a000-000000000002",
  username: "e2eoutsider",
};

interface PollTally {
  optionIdx: number;
  count: number;
}

interface Poll {
  id: string;
  messageId: string;
  question: string;
  options: string[];
  multi: boolean;
  closed: boolean;
  tallies: PollTally[];
  viewerOptionIdxs: number[];
}

describe("Message Polls E2E", () => {
  let server: TestServer;
  let api: ApiClient; // chat owner
  let apiParticipant: ApiClient;
  let apiOutsider: ApiClient;
  let chatId: string;
  let msg1Id: string;
  let msg2Id: string;
  let poll1: Poll; // single-choice
  let poll2: Poll; // multi-choice

  beforeAll(async () => {
    server = await createTestServer({ auth: { required: true, }, },);
    await seedUsers(server.db,);
    const db = server.db;
    await db
      .insertInto("users",)
      .values([
        {
          id: PARTICIPANT.id,
          username: PARTICIPANT.username,
          display_name: "E2E Participant",
          secret_hash: PASSWORD_HASH,
          role: "user",
          status: "active",
          settings: "{}",
        },
        {
          id: OUTSIDER.id,
          username: OUTSIDER.username,
          display_name: "E2E Outsider",
          secret_hash: PASSWORD_HASH,
          role: "user",
          status: "active",
          settings: "{}",
        },
      ],)
      .onConflict((oc,) => oc.column("username",).doNothing())
      .execute();

    // Seed users already have their own actor rows (user id doubles as actor id).
    await insertActors(db, PARTICIPANT.id, {
      id: PARTICIPANT.id,
      user_id: PARTICIPANT.id,
    },);

    const actorId = SEED.user.id;
    chatId = await insertChats(db, "Poll E2E Chat", SEED.user.id, {
      visibility: ChatVisibility.Private,
    },);

    await insertChatParticipants(db, chatId, PARTICIPANT.id,);
    msg1Id = await insertMessages(db, chatId, actorId, MessageRole.User, "Poll message one",);
    msg2Id = await insertMessages(db, chatId, actorId, MessageRole.User, "Poll message two",);

    api = createClient(server.url,);
    await api.loginAs(SEED.user.username, SEED.user.password,);
    apiParticipant = createClient(server.url,);
    await apiParticipant.loginAs(PARTICIPANT.username, "password",);
    apiOutsider = createClient(server.url,);
    await apiOutsider.loginAs(OUTSIDER.username, "password",);
  },);

  afterAll(async () => {
    await server.close();
  },);

  test("participant votes and switches on a single-choice poll", async () => {
    const createRes = await api.post<Poll>(`/api/v1/messages/${msg1Id}/poll`, {
      question: "Pick one",
      options: ["Alpha", "Beta", "Gamma",],
      multi: false,
    },);

    expect(createRes.ok,).toBe(true,);
    poll1 = createRes.data!;
    expect(poll1.multi,).toBe(false,);
    expect(poll1.closed,).toBe(false,);

    const voteRes = await apiParticipant.post<Poll>(`/api/v1/messages/${msg1Id}/poll/vote`, {
      optionIdx: 0,
    },);

    expect(voteRes.ok,).toBe(true,);
    expect(voteRes.data!.tallies,).toEqual([{ optionIdx: 0, count: 1, },],);
    expect(voteRes.data!.viewerOptionIdxs,).toEqual([0,],);

    const switchRes = await apiParticipant.post<Poll>(`/api/v1/messages/${msg1Id}/poll/vote`, {
      optionIdx: 2,
    },);

    expect(switchRes.ok,).toBe(true,);
    expect(switchRes.data!.tallies,).toEqual([{ optionIdx: 2, count: 1, },],);
    expect(switchRes.data!.viewerOptionIdxs,).toEqual([2,],);

    const rows = await server.db
      .selectFrom("poll_votes",)
      .selectAll()
      .where("poll_id", "=", poll1.id,)
      .where("user_id", "=", PARTICIPANT.id,)
      .execute();

    expect(rows.length,).toBe(1,);
    expect(rows[0]!.option_idx,).toBe(2,);
  });

  test("concurrent single-choice votes leave exactly one vote", async () => {
    const votes = [0, 1, 2, 0, 1,];
    const results = await Promise.all(
      votes.map((optionIdx,) =>
        apiParticipant.post<Poll>(`/api/v1/messages/${msg1Id}/poll/vote`, {
          optionIdx,
        },)
      ),
    );

    for (const res of results) {
      expect(res.ok,).toBe(true,);
      expect(res.status,).toBe(200,);
    }

    const rows = await server.db
      .selectFrom("poll_votes",)
      .selectAll()
      .where("poll_id", "=", poll1.id,)
      .where("user_id", "=", PARTICIPANT.id,)
      .execute();

    expect(rows.length,).toBe(1,);

    const pollRes = await apiParticipant.get<Poll>(`/api/v1/messages/${msg1Id}/poll`,);
    expect(pollRes.ok,).toBe(true,);
    const total = pollRes.data!.tallies.reduce((sum, tally,) => sum + tally.count, 0,);
    expect(total,).toBe(1,);
    expect(pollRes.data!.viewerOptionIdxs.length,).toBe(1,);
  });

  test("multi-choice poll accumulates distinct options idempotently", async () => {
    const createRes = await api.post<Poll>(`/api/v1/messages/${msg2Id}/poll`, {
      question: "Pick any",
      options: ["Alpha", "Beta", "Gamma",],
      multi: true,
    },);

    expect(createRes.ok,).toBe(true,);
    poll2 = createRes.data!;
    expect(poll2.multi,).toBe(true,);

    const vote0 = await apiParticipant.post<Poll>(`/api/v1/messages/${msg2Id}/poll/vote`, {
      optionIdx: 0,
    },);

    expect(vote0.ok,).toBe(true,);

    const vote1 = await apiParticipant.post<Poll>(`/api/v1/messages/${msg2Id}/poll/vote`, {
      optionIdx: 1,
    },);

    expect(vote1.ok,).toBe(true,);
    expect(vote1.data!.viewerOptionIdxs.sort(),).toEqual([0, 1,],);

    // Repeat vote on option 0 stays idempotent.
    const repeat = await apiParticipant.post<Poll>(`/api/v1/messages/${msg2Id}/poll/vote`, {
      optionIdx: 0,
    },);

    expect(repeat.ok,).toBe(true,);
    expect(repeat.data!.viewerOptionIdxs.sort(),).toEqual([0, 1,],);
    expect(repeat.data!.tallies.find((t,) => t.optionIdx === 0)!.count,).toBe(1,);
    expect(repeat.data!.tallies.find((t,) => t.optionIdx === 1)!.count,).toBe(1,);

    const rows = await server.db
      .selectFrom("poll_votes",)
      .selectAll()
      .where("poll_id", "=", poll2.id,)
      .where("user_id", "=", PARTICIPANT.id,)
      .execute();

    expect(rows.length,).toBe(2,);
  });

  test("chat polls list both polls with viewer-scoped tallies", async () => {
    const res = await api.get<Poll[]>(`/api/v1/chats/${chatId}/polls`,);
    expect(res.ok,).toBe(true,);
    expect(res.data!.length,).toBe(2,);
    const ids = res.data!.map((p,) => p.id).sort();
    expect(ids,).toEqual([poll1.id, poll2.id,].sort(),);
    // Owner has not voted anywhere.
    for (const poll of res.data!) {
      expect(poll.viewerOptionIdxs,).toEqual([],);
    }

    // Participant still sees their own votes.
    const asParticipant = await apiParticipant.get<Poll[]>(`/api/v1/chats/${chatId}/polls`,);
    expect(asParticipant.ok,).toBe(true,);
    const participantPoll1 = asParticipant.data!.find((p,) => p.id === poll1.id)!;
    expect(participantPoll1.viewerOptionIdxs.length,).toBe(1,);
  });

  test("non-participant user is denied read and vote (404)", async () => {
    const readRes = await apiOutsider.get<Poll>(`/api/v1/messages/${msg1Id}/poll`,);
    expect(readRes.ok,).toBe(false,);
    expect(readRes.status,).toBe(404,);
    expect(readRes.code,).toBeTruthy();

    const voteRes = await apiOutsider.post<Poll>(`/api/v1/messages/${msg1Id}/poll/vote`, {
      optionIdx: 0,
    },);

    expect(voteRes.ok,).toBe(false,);
    expect(voteRes.status,).toBe(404,);
    expect(voteRes.code,).toBeTruthy();
  });

  test("unauthenticated client receives 401", async () => {
    const anon = createClient(server.url,);
    const readRes = await anon.get<Poll>(`/api/v1/messages/${msg1Id}/poll`,);
    expect(readRes.ok,).toBe(false,);
    expect(readRes.status,).toBe(401,);

    const voteRes = await anon.post<Poll>(`/api/v1/messages/${msg1Id}/poll/vote`, {
      optionIdx: 0,
    },);

    expect(voteRes.ok,).toBe(false,);
    expect(voteRes.status,).toBe(401,);
  });

  test("invalid option index returns 400", async () => {
    const res = await apiParticipant.post<Poll>(`/api/v1/messages/${msg2Id}/poll/vote`, {
      optionIdx: 99,
    },);

    expect(res.ok,).toBe(false,);
    expect(res.status,).toBe(400,);
    expect(res.code,).toBeTruthy();
  });

  test("closed poll rejects votes with 409", async () => {
    const closeRes = await api.post<Poll>(`/api/v1/messages/${msg1Id}/poll/close`,);
    expect(closeRes.ok,).toBe(true,);
    expect(closeRes.data!.closed,).toBe(true,);

    const voteRes = await apiParticipant.post<Poll>(`/api/v1/messages/${msg1Id}/poll/vote`, {
      optionIdx: 1,
    },);

    expect(voteRes.ok,).toBe(false,);
    expect(voteRes.status,).toBe(409,);
    expect(voteRes.error,).toBe("Poll is closed",);
  });
});
