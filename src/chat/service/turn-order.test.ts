// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { MessageRole, MessageStatus, MessageVisibility, TurnStrategy, } from "../../db/enums";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertMessages, } from "../../test-utils/insert-helpers";
import { resolveGroupTurnOrder, } from "./turn-order";

describe("resolveGroupTurnOrder", () => {
  test("omits impersonated and muted actors from the indicator", async () => {
    createLogger({ level: "error", },);
    const { db, sqlite, } = await createTestDb();
    try {
      const userId = "user-order";
      const chatId = "chat-order";

      await db
        .insertInto("users",)
        .values({
          id: userId,
          username: "orderer",
          display_name: "Orderer",
          role: "solo",
          status: "active",
          settings: "{}",
        },)
        .execute();

      const actor = (id: string, actorType: string, agentType: string,) => ({
        id,
        actor_type: actorType,
        display_name: id,
        owner_id: userId,
        agent_type: agentType,
        settings: "{}",
        import_spec: "raw",
        data_source_format: "json",
        data_raw: null,
      });

      await db
        .insertInto("actors",)
        .values([
          actor(userId, "user", "none",),
          actor("actor-alice", "character", "ai",),
          actor("actor-bob", "character", "ai",),
          actor("actor-carol", "character", "ai",),
        ] as never,)
        .execute();

      await db
        .insertInto("chats",)
        .values({
          id: chatId,
          name: "Order Chat",
          type: "group",
          mode: "group",
          turn_strategy: TurnStrategy.RoundRobin,
          created_by: userId,
        } as never,)
        .execute();

      await db
        .insertInto("chat_participants",)
        .values([
          {
            chat_id: chatId,
            actor_id: userId,
            role_in_chat: "owner",
            talkativity: 5,
            impersonate_actor_id: "actor-bob",
          },
          { chat_id: chatId, actor_id: "actor-alice", role_in_chat: "member", talkativity: 5, },
          { chat_id: chatId, actor_id: "actor-bob", role_in_chat: "member", talkativity: 5, },
          {
            chat_id: chatId,
            actor_id: "actor-carol",
            role_in_chat: "member",
            talkativity: 5,
            muted_until: new Date(Date.now() + 60_000,).toISOString(),
          },
        ] as never,)
        .execute();

      // Bob is the latest speaker; the buggy indicator names the muted Carol next.
      await insertMessages(db, chatId, "actor-bob", MessageRole.User, "latest", {
        status: MessageStatus.Confirmed,
        visibility: MessageVisibility.Visible,
      },);

      const out = await resolveGroupTurnOrder(db, chatId,);

      expect(out?.currentActorId,).toBe("actor-bob",);
      expect(out?.order.map((slot,) => slot.actor_id),).toEqual(["actor-alice",],);
      expect(out?.nextActorId,).toBe("actor-alice",);
      expect(out?.order[0]?.isNext,).toBe(true,);
    } finally {
      sqlite.close();
    }
  });
});
