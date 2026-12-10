// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * `/impersonate` assistant leg: an assistant participant caller sets and
 * clears its own impersonation server-side under the driving principal;
 * a user caller keeps the legacy frontend-action result.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { ActorType, AgentType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { principalKind, } from "../../middleware/principal-kind";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { type CommandContext, type CommandResult, getCommand, } from "./registry";
import "./impersonate";

const OWNER_ID = crypto.randomUUID();
const MEMBER_ID = crypto.randomUUID();
const ASSISTANT_ID = crypto.randomUUID();
const HERO_ID = crypto.randomUUID();
const CHAT_ID = crypto.randomUUID();

let db: Kysely<DB>;

async function impersonatedActorId(): Promise<string | null> {
  const row = await db
    .selectFrom("chat_participants",)
    .select("impersonate_actor_id",)
    .where("chat_id", "=", CHAT_ID,)
    .where("actor_id", "=", ASSISTANT_ID,)
    .executeTakeFirstOrThrow();

  return row.impersonate_actor_id;
}

function assistantCtx(principalUserId: string | null,): CommandContext {
  return {
    chatId: CHAT_ID,
    db,
    userId: ASSISTANT_ID,
    ...(principalUserId
      ? { principal: { kind: principalKind("user",), userId: principalUserId, }, }
      : {}),
  };
}

async function runImpersonate(
  args: string[],
  ctx: CommandContext,
): Promise<CommandResult> {
  const handler = getCommand("impersonate",);
  if (!handler) { throw new Error("impersonate command not registered",); }
  return handler(args, ctx,);
}

beforeAll(async () => {
  createLogger({ level: "error", },);
  ({ db, } = await createTestDb());

  await insertUsers(db, `owner-${OWNER_ID}`, "Owner", { id: OWNER_ID, } as never,);
  await insertActors(db, "Owner", {
    id: OWNER_ID,
    user_id: OWNER_ID,
    owner_id: OWNER_ID,
    actor_type: ActorType.User,
  } as never,);

  await insertUsers(db, `member-${MEMBER_ID}`, "Member", { id: MEMBER_ID, } as never,);
  await insertActors(db, "Member", {
    id: MEMBER_ID,
    user_id: MEMBER_ID,
    owner_id: MEMBER_ID,
    actor_type: ActorType.User,
  } as never,);

  await insertActors(db, "Assistant", {
    id: ASSISTANT_ID,
    actor_type: ActorType.Character,
    agent_type: AgentType.Ai,
    owner_id: OWNER_ID,
  } as never,);

  await insertActors(db, "Hero", {
    id: HERO_ID,
    actor_type: ActorType.Character,
    owner_id: OWNER_ID,
  } as never,);

  await insertChats(db, "Assistant chat", OWNER_ID, { id: CHAT_ID, } as never,);
  await insertChatParticipants(db, CHAT_ID, OWNER_ID, {},);
  await insertChatParticipants(db, CHAT_ID, MEMBER_ID, {},);
  await insertChatParticipants(db, CHAT_ID, ASSISTANT_ID, {},);
  await insertChatParticipants(db, CHAT_ID, HERO_ID, {},);
  await db
    .insertInto("chat_owners",)
    .values({ chat_id: CHAT_ID, user_id: OWNER_ID, },)
    .onConflict((oc,) => oc.doNothing())
    .execute();
},);

afterAll(async () => {
  await db.destroy();
},);

describe("/impersonate assistant leg", () => {
  test("assistant caller sets impersonation on its own row", async () => {
    const result = await runImpersonate(["Hero",], assistantCtx(OWNER_ID,),);
    expect(result.action,).toBeUndefined();
    expect(result.systemMessage,).toContain('Impersonating as "Hero"',);
    expect(await impersonatedActorId(),).toBe(HERO_ID,);
  });

  test("assistant caller clears impersonation with off", async () => {
    const result = await runImpersonate(["off",], assistantCtx(OWNER_ID,),);
    expect(result.systemMessage,).toBe("Stopped impersonating.",);
    expect(await impersonatedActorId(),).toBeNull();
  });

  test("refused when the driving principal is not a chat manager", async () => {
    const result = await runImpersonate(["Hero",], assistantCtx(MEMBER_ID,),);
    expect(result.systemMessage,).toContain("Impersonation refused:",);
    expect(await impersonatedActorId(),).toBeNull();
  });

  test("refused when no principal drives the turn", async () => {
    const result = await runImpersonate(["Hero",], assistantCtx(null,),);
    expect(result.systemMessage,).toContain("Impersonation refused:",);
    expect(await impersonatedActorId(),).toBeNull();
  });

  test("refused for a character that is not a chat participant", async () => {
    const result = await runImpersonate(["Ghost",], assistantCtx(OWNER_ID,),);
    expect(result.systemMessage,).toContain("not a participant",);
    expect(await impersonatedActorId(),).toBeNull();
  });

  test("user caller keeps the legacy frontend action", async () => {
    const result = await runImpersonate(["Hero",], {
      chatId: CHAT_ID,
      db,
      userId: OWNER_ID,
      principal: { kind: principalKind("user",), userId: OWNER_ID, },
    },);

    expect(result.action,).toBe("impersonate-select",);
    expect(result.actionPayload,).toEqual({ characterName: "Hero", },);
    expect(await impersonatedActorId(),).toBeNull();
  });
});
