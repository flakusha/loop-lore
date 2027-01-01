// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { UNRESTRICTED_SPOILER_SCOPE, } from "../../chat/spoiler-free";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertMessages, insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import {
  isMessageInScope,
  requestSpoilerFree,
  resolveReadSpoilerScope,
  spoilerHiddenResponse,
} from "./read-handler-shared";
import {
  getMessageHandler,
  getMessageVariantHandler,
  getMessageVariantsHandler,
  listMessagesHandler,
  patchMessageVariantHandler,
} from "./read-handlers";
import type { ReadHandlerDeps, } from "./read-handlers";

let db: Kysely<DB>;
let deps: ReadHandlerDeps;
let ownerId: string;
let actorId: string;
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
  actorId = uid();
  await insertActors(db, "Actor", { id: actorId, user_id: ownerId, owner_id: ownerId, } as never,);
  chatId = uid();
  await insertChats(db, "Read chat", ownerId, { id: chatId, } as never,);

  parentId = await insertMessages(db, chatId, actorId, "assistant", "parent", {
    id: uid(),
    swipe_index: 0,
  },);

  variant0Id = await insertMessages(db, chatId, actorId, "assistant", "variant zero", {
    id: uid(),
    parent_id: parentId,
    swipe_index: 0,
  },);

  variant1Id = await insertMessages(db, chatId, actorId, "assistant", "variant one", {
    id: uid(),
    parent_id: parentId,
    swipe_index: 1,
  },);

  await insertMessages(db, chatId, actorId, "assistant", "hidden sibling", {
    id: uid(),
    parent_id: parentId,
    swipe_index: 2,
    visibility: "auto_hidden",
  },);
},);

afterEach(async () => {
  await db.destroy();
},);

type CtxOverrides = {
  params?: Record<string, string>;
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
};

function ctx(overrides: CtxOverrides = {},): never {
  return {
    params: overrides.params ?? {},
    query: overrides.query ?? {},
    body: overrides.body ?? {},
    request: new Request("http://localhost/api/v1/chats/x/messages", { headers: overrides.headers ?? {}, },),
    userId: ownerId,
    userRole: "user",
  } as never;
}

describe("read-handlers", () => {
  test("listMessagesHandler returns the seeded page for the owner", async () => {
    const res = await listMessagesHandler(deps, ctx({ params: { id: chatId, }, },),);
    expect(res.status,).toBe(200,);
    const body = await res.text();
    expect(body,).toContain("variant zero",);
    expect(body,).toContain("parent",);
  });

  test("markdown negotiation: list renders sections on Accept/?format; denied chat stays JSON 404", async () => {
    const byFormat = await listMessagesHandler(
      deps,
      ctx({ params: { id: chatId, }, query: { format: "markdown", }, },),
    );

    expect(byFormat.status,).toBe(200,);
    expect(byFormat.headers.get("content-type",),).toContain("text/markdown",);
    expect(byFormat.headers.get("vary",),).toBe("Accept",);
    expect(await byFormat.text(),).toContain("### assistant\n\nparent",);

    const byAccept = await listMessagesHandler(
      deps,
      ctx({ params: { id: chatId, }, headers: { Accept: "text/markdown", }, },),
    );

    expect(byAccept.headers.get("content-type",),).toContain("text/markdown",);

    const denied = await listMessagesHandler(
      deps,
      ctx({ params: { id: uid(), }, query: { format: "markdown", }, },),
    );

    expect(denied.status,).toBe(404,);
    expect(denied.headers.get("content-type",),).toContain("application/json",);
  });

  test("markdown negotiation: single get renders one section", async () => {
    const res = await getMessageHandler(
      deps,
      ctx({ params: { id: variant0Id, }, headers: { Accept: "text/markdown", }, },),
    );

    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-type",),).toContain("text/markdown",);
    expect(await res.text(),).toContain("variant zero",);
  });

  test("getMessageHandler renders one message and 404s on a missing id", async () => {
    const hit = await getMessageHandler(deps, ctx({ params: { id: variant0Id, }, },),);
    expect(hit.status,).toBe(200,);
    const parsed = await hit.json() as { id: string; content: string };
    expect(parsed.id,).toBe(variant0Id,);
    expect(parsed.content,).toBe("variant zero",);

    const miss = await getMessageHandler(deps, ctx({ params: { id: uid(), }, },),);
    expect(miss.status,).toBe(404,);
  });

  test("getMessageVariantsHandler lists only visible siblings; root has none", async () => {
    const res = await getMessageVariantsHandler(deps, ctx({ params: { id: variant0Id, }, },),);
    expect(res.status,).toBe(200,);
    const variants = await res.json() as { id: string; content: string }[];
    expect(variants.map((v,) => v.content),).toEqual(["variant zero", "variant one",],);

    const root = await getMessageVariantsHandler(deps, ctx({ params: { id: parentId, }, },),);
    expect(root.status,).toBe(200,);
    expect(await root.json(),).toEqual([],);
  });

  test("getMessageVariantHandler selects by index and rejects out-of-range", async () => {
    const hit = await getMessageVariantHandler(
      deps,
      ctx({
        params: { id: variant0Id, },
        query: { variantIndex: 1, },
      },),
    );

    expect(hit.status,).toBe(200,);
    const selected = await hit.json() as { id: string };
    expect(selected.id,).toBe(variant1Id,);

    const miss = await getMessageVariantHandler(
      deps,
      ctx({
        params: { id: variant0Id, },
        query: { variantIndex: 9, },
      },),
    );

    expect(miss.status,).toBe(400,);
  });

  test("patchMessageVariantHandler persists the selection on the parent", async () => {
    const res = await patchMessageVariantHandler(
      deps,
      ctx({
        params: { id: variant0Id, },
        body: { variantIndex: 1, },
      },),
    );

    expect(res.status,).toBe(200,);

    const parent = await db.selectFrom("messages",).select("selected_swipe_index",).where("id", "=", parentId,)
      .executeTakeFirstOrThrow();

    expect(parent.selected_swipe_index,).toBe(1,);

    const miss = await patchMessageVariantHandler(
      deps,
      ctx({
        params: { id: variant0Id, },
        body: { variantIndex: 9, },
      },),
    );

    expect(miss.status,).toBe(400,);
  });
});

describe("read-handler-shared spoiler helpers", () => {
  test("requestSpoilerFree only accepts literal boolean true", () => {
    expect(requestSpoilerFree({ spoilerFree: true, },),).toBe(true,);
    expect(requestSpoilerFree({ spoilerFree: false, },),).toBe(false,);
    expect(requestSpoilerFree({},),).toBe(false,);
    expect(requestSpoilerFree(null,),).toBe(false,);
    expect(requestSpoilerFree(undefined,),).toBe(false,);
    expect(requestSpoilerFree({ spoilerFree: "true", },),).toBe(false,);
  });

  test("resolveReadSpoilerScope: unrestricted by default, restricted on active branch", async () => {
    expect(await resolveReadSpoilerScope(db, chatId, false,),).toBe(UNRESTRICTED_SPOILER_SCOPE,);
    // No active branch yet: even opted-in reads stay unrestricted.
    expect(await resolveReadSpoilerScope(db, chatId, true,),).toBe(UNRESTRICTED_SPOILER_SCOPE,);

    const branchId = uid();
    await db.insertInto("chat_branches",).values({
      id: branchId,
      chat_id: chatId,
      parent_message_id: parentId,
      name: "Main",
      is_active: 1,
    },).execute();

    await db.updateTable("chats",).set({ active_branch_id: branchId, },).where("id", "=", chatId,).execute();

    const restricted = await resolveReadSpoilerScope(db, chatId, true,);
    expect(restricted.active,).toBe(true,);
    expect(restricted.branchId,).toBe(branchId,);
    expect([...restricted.allowedMessageIds!,],).toEqual([parentId,],);
    expect(isMessageInScope(restricted, parentId,),).toBe(true,);
    expect(isMessageInScope(restricted, variant0Id,),).toBe(false,);
    expect(isMessageInScope(UNRESTRICTED_SPOILER_SCOPE, variant0Id,),).toBe(true,);
  });

  test("spoilerHiddenResponse is the indistinguishable 404 envelope", async () => {
    const res = spoilerHiddenResponse();
    expect(res.status,).toBe(404,);
    expect(await res.text(),).toContain("Message not found",);
  });
});
