// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Participant gate for `PATCH /messages/:id/variant`: persisting
 * `selected_swipe_index` is shared chat state, so read-level access
 * (public-chat strangers/guests) must not be enough to write it. The
 * GET selector stays guest-open.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { ChatVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertMessages, insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { getMessageVariantHandler, patchMessageVariantHandler, } from "./read-handlers";
import type { ReadHandlerDeps, } from "./read-handlers";

let db: Kysely<DB>;
let deps: ReadHandlerDeps;
let ownerId: string;
let ownerActorId: string;
let participantId: string;
let strangerId: string;
let chatId: string;
let parentId: string;
let variant0Id: string;
let variant1Id: string;

beforeEach(async () => {
  createLogger({ level: "error", },);
  ({ db, } = await createTestDb());
  deps = { database: db, config: {} as never, regexTransforms: [], } as unknown as ReadHandlerDeps;

  ownerId = uid();
  await insertUsers(db, "Owner", "Owner", { id: ownerId, } as never,);
  ownerActorId = uid();
  await insertActors(db, "OwnerActor", { id: ownerActorId, user_id: ownerId, owner_id: ownerId, } as never,);

  participantId = uid();
  await insertUsers(db, "Participant", "Participant", { id: participantId, } as never,);
  await insertActors(db, "ParticipantActor", { id: participantId, user_id: participantId, } as never,);

  strangerId = uid();
  await insertUsers(db, "Stranger", "Stranger", { id: strangerId, } as never,);

  chatId = uid();
  await insertChats(db, "Variant chat", ownerId, { id: chatId, visibility: ChatVisibility.Public, } as never,);
  await db.insertInto("chat_participants",).values({
    chat_id: chatId,
    actor_id: participantId,
    role_in_chat: "member",
    talkativity: 5,
  } as never,).execute();

  parentId = await insertMessages(db, chatId, ownerActorId, "assistant", "parent", {
    id: uid(),
    swipe_index: 0,
  },);

  variant0Id = await insertMessages(db, chatId, ownerActorId, "assistant", "variant zero", {
    id: uid(),
    parent_id: parentId,
    swipe_index: 0,
  },);

  variant1Id = await insertMessages(db, chatId, ownerActorId, "assistant", "variant one", {
    id: uid(),
    parent_id: parentId,
    swipe_index: 1,
  },);
},);

afterEach(async () => {
  await db.destroy();
},);

type CtxOverrides = {
  params?: Record<string, string>;
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
  userId?: string | null;
  userRole?: string;
};

function ctx(overrides: CtxOverrides = {},): never {
  return {
    params: overrides.params ?? {},
    query: overrides.query ?? {},
    body: overrides.body ?? {},
    request: new Request("http://localhost/api/v1/messages/x/variant",),
    userId: overrides.userId === undefined ? ownerId : overrides.userId,
    userRole: overrides.userRole ?? "user",
  } as never;
}

/** Current persisted selection on the parent row. */
async function selectedSwipeIndex(): Promise<unknown> {
  const parent = await db.selectFrom("messages",).select("selected_swipe_index",).where("id", "=", parentId,)
    .executeTakeFirstOrThrow();

  return parent.selected_swipe_index;
}

describe("patchMessageVariantHandler participant gate", () => {
  test("a stranger on a public chat is denied (404) and the selection is unchanged", async () => {
    const before = await selectedSwipeIndex();

    const res = await patchMessageVariantHandler(
      deps,
      ctx({
        params: { id: variant0Id, },
        body: { variantIndex: 1, },
        userId: strangerId,
      },),
    );

    expect(res.status,).toBe(404,);
    expect(await selectedSwipeIndex(),).toBe(before,);
  });

  test("an anon guest caller is denied (404) and the selection is unchanged", async () => {
    const before = await selectedSwipeIndex();

    const res = await patchMessageVariantHandler(
      deps,
      ctx({
        params: { id: variant0Id, },
        body: { variantIndex: 1, },
        userId: null,
        userRole: "guest",
      },),
    );

    expect(res.status,).toBe(404,);
    expect(await selectedSwipeIndex(),).toBe(before,);
  });

  test("a chat participant can persist the selection", async () => {
    const res = await patchMessageVariantHandler(
      deps,
      ctx({
        params: { id: variant0Id, },
        body: { variantIndex: 1, },
        userId: participantId,
      },),
    );

    expect(res.status,).toBe(200,);
    expect(await selectedSwipeIndex(),).toBe(1,);
  });

  test("the chat owner can persist the selection", async () => {
    const res = await patchMessageVariantHandler(
      deps,
      ctx({
        params: { id: variant0Id, },
        body: { variantIndex: 1, },
        userId: ownerId,
      },),
    );

    expect(res.status,).toBe(200,);
    expect(await selectedSwipeIndex(),).toBe(1,);
  });

  test("the GET selector remains open to strangers and guests", async () => {
    const strangerRes = await getMessageVariantHandler(
      deps,
      ctx({
        params: { id: variant0Id, },
        query: { variantIndex: 1, },
        userId: strangerId,
      },),
    );

    expect(strangerRes.status,).toBe(200,);
    const strangerBody = await strangerRes.json() as { id: string };
    expect(strangerBody.id,).toBe(variant1Id,);

    const guestRes = await getMessageVariantHandler(
      deps,
      ctx({
        params: { id: variant0Id, },
        query: { variantIndex: 1, },
        userId: null,
        userRole: "guest",
      },),
    );

    expect(guestRes.status,).toBe(200,);
    const guestBody = await guestRes.json() as { id: string };
    expect(guestBody.id,).toBe(variant1Id,);
  });
});
