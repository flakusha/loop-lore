// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * E2E: Multi-assistant / multi-LLM chat rows
 *
 * A group chat with TWO AI assistants: sequential generate turns for each
 * assistant (the mock provider stands in for the two LLMs) produce two
 * DISTINCT assistant rows in the chat, in order, each attributed to the
 * actor that generated it (row id <-> actor pairing via the generate
 * responses) and each exposing the mock LLM provider on the message read.
 * (Ticket TASK-1-0-0-gap-verify-multi-assistant-and-multi-llm-chat-rows is a
 * verification ticket marked shipped; this flow covers the runtime behavior.)
 */

import { ActorType, AgentType, ChatMode, ChatType, } from "@/db/enums";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { type ApiClient, createClient, } from "../helpers/client";
import { SEED, seedAll, } from "../helpers/seed";
import { createTestServer, type TestServer, } from "../helpers/server";

/** Second assistant actor row (deterministic id, hex-only for route regexes). */
const SECOND_ASSISTANT_ID = "a0000015-0000-4000-a000-000000000001";
const SECOND_ASSISTANT_NAME = "E2E Second Assistant";

interface MessageListItem {
  id: string;
  role: string;
  content: string;
  created_at: string;
}

describe("Multi-assistant chat rows E2E", () => {
  let server: TestServer;
  let api: ApiClient;
  let groupId = "";
  let firstMessageId = "";
  let secondMessageId = "";

  beforeAll(async () => {
    server = await createTestServer({ auth: { required: true, }, }, true,);
    await seedAll(server.db,);
    api = createClient(server.url,);
    await api.loginAs(SEED.user.username, SEED.user.password,);

    // Second AI assistant in the same group chat.
    await server.db.insertInto("actors",).values({
      id: SECOND_ASSISTANT_ID,
      actor_type: ActorType.Character,
      display_name: SECOND_ASSISTANT_NAME,
      user_id: SEED.user.id,
      owner_id: SEED.user.id,
      agent_type: AgentType.Ai,
      description: "Second assistant for E2E testing",
      system_prompt: "You are the second test assistant.",
      settings: "{}",
      import_spec: "raw",
    },).execute();

    const chatRes = await api.post<{ id: string }>("/api/v1/chats", {
      name: "Multi-Assistant Group",
      type: ChatType.Group,
      mode: ChatMode.Group,
    },);

    expect(chatRes.ok,).toBe(true,);
    groupId = chatRes.data!.id;

    for (const actorId of [SEED.character.id, SECOND_ASSISTANT_ID,]) {
      const joinRes = await api.post(`/api/v1/chats/${groupId}/participants`, { actorId, },);
      expect(joinRes.ok,).toBe(true,);
    }

    // The user message both assistants reply under.
    await server.db.insertInto("messages",).values({
      id: "a0000015-0000-4000-a000-000000000002",
      chat_id: groupId,
      actor_id: SEED.user.id,
      role: "user",
      content: "Both assistants, please answer.",
      content_format: "markdown",
      content_type: "text",
      content_encoding: "identity",
      status: "confirmed",
      visibility: "visible",
    },).execute();
  },);

  afterAll(async () => {
    await server.close();
  },);

  test("two assistant turns create two distinct attributed rows in order", async () => {
    const first = await api.post<{ ok: boolean; messageId: string }>("/api/v1/generation/generate", {
      chatId: groupId,
      parentMessageId: "a0000015-0000-4000-a000-000000000002",
      actorId: SEED.character.id,
      idempotencyKey: "multi-asst-1",
      prompt: [{ role: "user", content: "First assistant turn", },],
      stream: false,
    },);

    expect(first.ok,).toBe(true,);
    firstMessageId = first.data!.messageId;

    const second = await api.post<{ ok: boolean; messageId: string }>("/api/v1/generation/generate", {
      chatId: groupId,
      parentMessageId: "a0000015-0000-4000-a000-000000000002",
      actorId: SECOND_ASSISTANT_ID,
      idempotencyKey: "multi-asst-2",
      prompt: [{ role: "user", content: "Second assistant turn", },],
      stream: false,
    },);

    expect(second.ok,).toBe(true,);
    secondMessageId = second.data!.messageId;

    expect(firstMessageId,).not.toBe(secondMessageId,);

    const list = await api.get<{ data: MessageListItem[] }>(`/api/v1/chats/${groupId}/messages`,);
    expect(list.ok,).toBe(true,);
    const assistants = list.data!.data.filter((row,) => row.role === "assistant");
    expect(assistants.map((row,) => row.id),).toEqual([firstMessageId, secondMessageId,],);
  });

  test("each row carries the generating actor and the exposed LLM provider", async () => {
    // The chat list contract does not include actor attribution; the single
    // message read is the surface that exposes it.
    const firstRow = await server.db.selectFrom("messages",).selectAll()
      .where("id", "=", firstMessageId,).executeTakeFirstOrThrow();

    expect(firstRow.actor_id,).toBe(SEED.character.id,);

    const secondRow = await server.db.selectFrom("messages",).selectAll()
      .where("id", "=", secondMessageId,).executeTakeFirstOrThrow();

    expect(secondRow.actor_id,).toBe(SECOND_ASSISTANT_ID,);

    // LLM attribution the API exposes on the single-message read.
    for (const id of [firstMessageId, secondMessageId,]) {
      const res = await api.get<{ provider: string; role: string }>(`/api/v1/messages/${id}`,);
      expect(res.ok,).toBe(true,);
      expect(res.data!.role,).toBe("assistant",);
      expect(res.data!.provider,).toBe("mock-provider",);
    }
  });
});
