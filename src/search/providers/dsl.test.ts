// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { type Kysely, sql, } from "kysely";
import {
  AssetLinkEntity,
  AssetType,
  AssetVisibility,
  MessageContentType,
  MessageRole,
  MessageStatus,
  MessageVisibility,
} from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertAssetLinks,
  insertAssets,
  insertAssetTags,
  insertChatParticipants,
  insertChats,
  insertMessages,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { searchAssets, searchMessages, } from "../convenience";
import { parseDsl, } from "../dsl";
import { buildAssetDslPredicates, compileAssetClauses, } from "./assets";
import { buildMessageDslPredicates, compileMessageClauses, } from "./messages";

interface Fixture {
  db: Kysely<DB>;
  sqlite: Database;
  ownerId: string;
  outsiderId: string;
  outsiderName: string;
  targetAssetId: string;
  coLinkedId: string;
  archivedAssetId: string;
  taggedGlobalId: string;
  taggedOwnId: string;
  taggedOtherId: string;
  chatId: string;
  otherChatId: string;
  ownerActorId: string;
  characterActorId: string;
  tavernMessageId: string;
  actionMessageId: string;
  archivedMessageId: string;
  hiddenMessageId: string;
}

let f: Fixture;

beforeAll(async () => {
  const { db, sqlite, } = await createTestDb();
  const ownerId = uid();
  const outsiderId = uid();
  const outsiderName = `outsider-${outsiderId.slice(0, 8,)}`;
  await insertUsers(db, "dsl-owner", "Owner", { id: ownerId, } as never,);
  await insertUsers(db, outsiderName, "Outsider", { id: outsiderId, } as never,);
  const ownerActorId = uid();
  await insertActors(db, "Owner Persona", {
    id: ownerActorId,
    user_id: ownerId,
    owner_id: ownerId,
    actor_type: "user",
    visibility: "private",
  } as never,);

  const characterActorId = uid();
  await insertActors(db, "Barkeep", {
    id: characterActorId,
    owner_id: ownerId,
    actor_type: "character",
    visibility: "private",
  } as never,);

  const chatId = uid();
  await insertChats(db, "Tavern Tales", ownerId, { id: chatId, } as never,);
  await insertChatParticipants(db, chatId, ownerActorId, {},);
  await insertChatParticipants(db, chatId, characterActorId, {},);
  const otherChatId = uid();
  await insertChats(db, "Cellar", ownerId, { id: otherChatId, } as never,);
  await insertChatParticipants(db, otherChatId, ownerActorId, {},);

  const targetAssetId = await insertAssets(
    db,
    ownerId,
    "target old.png",
    "image/png",
    AssetType.Image,
    1024,
    "/target-old.png",
    {
      visibility: AssetVisibility.Private,
      width: 1024,
      height: 768,
      license: "CC-BY-4.0",
      content_hash: "abc123",
      alt_text: "cozy tavern",
      created_at: "2020-01-02T03:04:05Z",
    },
  );

  // Seed past the 2000-candidate cap with newer non-image assets whose names
  // also match "target": without SQL pushdown, the old image is never fetched.
  await sql`
    WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 2000)
    INSERT INTO assets (id, owner_id, filename, mime_type, asset_type, size_bytes, storage_path, visibility, created_at)
    SELECT 'cap-video-' || x, ${ownerId}, 'target video ' || x || '.mp4', 'video/mp4', 'video',
      100, '/v/' || x, 'private', '2026-12-19T00:00:00Z'
    FROM n
  `.execute(db,);

  const taggedGlobalId = await insertAssets(db, ownerId, "global tag.png", "image/png", AssetType.Image, 10, "/g.png", {
    visibility: AssetVisibility.Private,
  },);

  const taggedOwnId = await insertAssets(db, ownerId, "own tag.png", "image/png", AssetType.Image, 10, "/o.png", {
    visibility: AssetVisibility.Private,
  },);

  const taggedOtherId = await insertAssets(
    db,
    outsiderId,
    "other tag.png",
    "image/png",
    AssetType.Image,
    10,
    "/x.png",
    {
      visibility: AssetVisibility.Public,
    },
  );

  await insertAssetTags(db, taggedGlobalId, "Tavern", { scope: "global", },);
  await insertAssetTags(db, taggedOwnId, "tavern", { scope: "user", owner_id: ownerId, },);
  await insertAssetTags(db, taggedOtherId, "tavern", { scope: "user", owner_id: outsiderId, },);

  await insertAssetLinks(db, targetAssetId, AssetLinkEntity.Chat, chatId,);
  const coLinkedId = await insertAssets(db, ownerId, "co-linked.png", "image/png", AssetType.Image, 10, "/co.png", {
    visibility: AssetVisibility.Private,
  },);

  await insertAssetLinks(db, coLinkedId, AssetLinkEntity.Chat, chatId,);
  const archivedAssetId = await insertAssets(
    db,
    ownerId,
    "archived.png",
    "image/png",
    AssetType.Image,
    10,
    "/arch.png",
    {
      visibility: AssetVisibility.Private,
      archived_at: "2026-01-01T00:00:00Z",
    },
  );

  const tavernMessageId = uid();
  await insertMessages(db, chatId, ownerActorId, MessageRole.User, "tavern song", {
    id: tavernMessageId,
    content_plaintext: "tavern song about dragons",
    content_type: MessageContentType.Text,
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.Visible,
    created_at: "2026-01-05T10:00:00Z",
    edited_at: "2026-01-06T10:00:00Z",
  },);

  const actionMessageId = uid();
  await insertMessages(db, chatId, characterActorId, MessageRole.Assistant, "draws ale", {
    id: actionMessageId,
    content_plaintext: "tavern action with https://example.com and a picture",
    content_type: MessageContentType.Action,
    status: MessageStatus.Confirmed,
    visibility: MessageVisibility.Visible,
    model_id: "model-x",
    provider: "provider-y",
    attachments: JSON.stringify([{ assetId: "x", },],),
    created_at: "2026-02-10T10:00:00Z",
  },);

  const archivedMessageId = uid();
  await insertMessages(db, chatId, ownerActorId, MessageRole.User, "archived tavern", {
    id: archivedMessageId,
    content_plaintext: "archived tavern message",
    archived_at: "2026-03-01T00:00:00Z",
    created_at: "2026-03-01T00:00:00Z",
  },);

  const hiddenMessageId = uid();
  await insertMessages(db, chatId, ownerActorId, MessageRole.User, "hidden tavern", {
    id: hiddenMessageId,
    content_plaintext: "hidden tavern message",
    hidden_by: ownerId,
    created_at: "2026-03-02T00:00:00Z",
  },);

  f = {
    db,
    sqlite,
    ownerId,
    outsiderId,
    outsiderName,
    targetAssetId,
    coLinkedId,
    archivedAssetId,
    taggedGlobalId,
    taggedOwnId,
    taggedOtherId,
    chatId,
    otherChatId,
    ownerActorId,
    characterActorId,
    tavernMessageId,
    actionMessageId,
    archivedMessageId,
    hiddenMessageId,
  };
},);

afterAll(async () => {
  await f.db.destroy();
  f.sqlite.close();
},);

describe("asset DSL compile + provider", () => {
  test("pushdown reaches older matching rows past the 2000 candidate cap", async () => {
    const parsed = parseDsl("type:image",);
    const { filter, notices, } = await compileAssetClauses(f.db, parsed.clauses, f.ownerId,);
    expect(notices,).toEqual([],);
    const hits = await searchAssets(f.db, "target", { userId: f.ownerId, dsl: filter, },);
    expect(hits.map((h,) => h.id),).toContain(f.targetAssetId,);
  });

  test("term pushdown reaches older matches past the 2000 newest-assets cap", async () => {
    // No DSL filter: the 2000 newer videos fill the old newest-2000 window,
    // so the 2020 target was unreachable. The SQL substring filter bounds
    // the cap to matching rows instead.
    const hits = await searchAssets(f.db, "target old", { userId: f.ownerId, },);
    expect(hits.map((h,) => h.id),).toContain(f.targetAssetId,);
  });

  test("tag scope matches global + caller own tags, not another user's tag", async () => {
    const parsed = parseDsl("tag:tavern",);
    const { filter, } = await compileAssetClauses(f.db, parsed.clauses, f.ownerId,);
    const ownerHits = await searchAssets(f.db, "", { userId: f.ownerId, dsl: filter, },);
    const ids = ownerHits.map((h,) => h.id);
    expect(ids,).toContain(f.taggedGlobalId,);
    expect(ids,).toContain(f.taggedOwnId,);
    expect(ids,).not.toContain(f.taggedOtherId,);

    const outsiderCompiled = await compileAssetClauses(f.db, parsed.clauses, f.outsiderId,);
    const outsiderHits = await searchAssets(f.db, "", { userId: f.outsiderId, dsl: outsiderCompiled.filter, },);
    expect(outsiderHits.map((h,) => h.id),).toContain(f.taggedOtherId,);
    expect(outsiderHits.map((h,) => h.id),).not.toContain(f.taggedOwnId,);
  });

  test("belongs-to resolves visible entity names and reports unresolved names", async () => {
    const parsed = parseDsl('belongs-to:chat:"Tavern Tales"',);
    const { filter, notices, } = await compileAssetClauses(f.db, parsed.clauses, f.ownerId,);
    expect(notices,).toEqual([],);
    const hits = await searchAssets(f.db, "", { userId: f.ownerId, dsl: filter, },);
    expect(hits.map((h,) => h.id),).toContain(f.targetAssetId,);

    const ghost = parseDsl('belongs-to:chat:"No Such Chat"',);
    const ghostCompiled = await compileAssetClauses(f.db, ghost.clauses, f.ownerId,);
    expect(ghostCompiled.notices[0]?.code,).toBe("unresolved-value",);
    expect(await searchAssets(f.db, "", { userId: f.ownerId, dsl: ghostCompiled.filter, },),).toEqual([],);
  });

  test("co-linked returns companions of a visible target asset", async () => {
    const parsed = parseDsl(`co-linked:"${f.targetAssetId}"`,);
    const { filter, notices, } = await compileAssetClauses(f.db, parsed.clauses, f.ownerId,);
    expect(notices,).toEqual([],);
    const hits = await searchAssets(f.db, "", { userId: f.ownerId, dsl: filter, },);
    expect(hits.map((h,) => h.id),).toContain(f.coLinkedId,);
    expect(hits.map((h,) => h.id),).not.toContain(f.targetAssetId,);
  });

  test("owner:me, dimensions, hash, archived and negation", async () => {
    const dims = parseDsl("dims:1024x768",);
    const dimsCompiled = await compileAssetClauses(f.db, dims.clauses, f.ownerId,);
    expect(
      (await searchAssets(f.db, "", { userId: f.ownerId, dsl: dimsCompiled.filter, },)).map((h,) => h.id),
    ).toContain(f.targetAssetId,);

    const me = parseDsl("owner:me",);
    const meCompiled = await compileAssetClauses(f.db, me.clauses, f.ownerId,);
    const meIds = (await searchAssets(f.db, "", { userId: f.ownerId, dsl: meCompiled.filter, topK: 3000, },)).map((
      h,
    ) => h.id);

    expect(meIds,).toContain(f.targetAssetId,);

    const archived = parseDsl("archived:true",);
    const archivedCompiled = await compileAssetClauses(f.db, archived.clauses, f.ownerId,);
    const archivedIds = (await searchAssets(f.db, "", { userId: f.ownerId, dsl: archivedCompiled.filter, },)).map((
      h,
    ) => h.id);

    expect(archivedIds,).toEqual([f.archivedAssetId,],);

    const hash = parseDsl("hash:abc123",);
    const hashCompiled = await compileAssetClauses(f.db, hash.clauses, f.ownerId,);
    expect(
      (await searchAssets(f.db, "", { userId: f.ownerId, dsl: hashCompiled.filter, },)).map((h,) => h.id),
    ).toEqual([f.targetAssetId,],);

    const negated = parseDsl("-type:video",);
    const negatedCompiled = await compileAssetClauses(f.db, negated.clauses, f.ownerId,);
    const negatedHits = await searchAssets(f.db, "target", { userId: f.ownerId, dsl: negatedCompiled.filter, },);
    expect(negatedHits.map((h,) => h.id),).toContain(f.targetAssetId,);
  });
});

describe("message DSL compile + provider", () => {
  test("DSL filter ANDs with FTS and excludes archived/hidden defaults", async () => {
    const parsed = parseDsl("role:assistant",);
    const { filter, notices, } = await compileMessageClauses(f.db, parsed.clauses, f.ownerId,);
    expect(notices,).toEqual([],);
    const hits = await searchMessages(f.db, "tavern", { userId: f.ownerId, dsl: filter, },);
    expect(hits.map((h,) => h.id),).toEqual([f.actionMessageId,],);
  });

  test("DSL-only browse is access-gated and ordered newest first", async () => {
    const parsed = parseDsl('in-chat:"Tavern Tales"',);
    const { filter, notices, } = await compileMessageClauses(f.db, parsed.clauses, f.ownerId,);
    expect(notices,).toEqual([],);
    const hits = await searchMessages(f.db, "", { userId: f.ownerId, dsl: filter, },);
    expect(hits.map((h,) => h.id),).toEqual([f.actionMessageId, f.tavernMessageId,],);
    expect(hits.map((h,) => h.id),).not.toContain(f.archivedMessageId,);
    expect(hits.map((h,) => h.id),).not.toContain(f.hiddenMessageId,);

    const outsider = await searchMessages(f.db, "", { userId: f.outsiderId, dsl: filter, },);
    expect(outsider,).toEqual([],);
  });

  test("author, participant, fields, has, dates, and unresolved values", async () => {
    const author = parseDsl("author:Barkeep",);
    const authorCompiled = await compileMessageClauses(f.db, author.clauses, f.ownerId,);
    expect(authorCompiled.notices,).toEqual([],);
    expect(
      (await searchMessages(f.db, "", { userId: f.ownerId, dsl: authorCompiled.filter, },)).map((h,) => h.id),
    ).toEqual([f.actionMessageId,],);

    const byHandle = parseDsl(`author:${f.outsiderName}`,);
    const handleCompiled = await compileMessageClauses(f.db, byHandle.clauses, f.ownerId,);
    expect(handleCompiled.notices.map((n,) => n.code),).toEqual(["unresolved-value",],);
    expect(await searchMessages(f.db, "", { userId: f.ownerId, dsl: handleCompiled.filter, },),).toEqual([],);

    const participant = parseDsl("participant:Barkeep",);
    const participantCompiled = await compileMessageClauses(f.db, participant.clauses, f.ownerId,);
    expect(
      (await searchMessages(f.db, "", { userId: f.ownerId, dsl: participantCompiled.filter, },)).map((h,) => h.id),
    ).toEqual([f.actionMessageId, f.tavernMessageId,],);

    const details = parseDsl("type:action status:confirmed model:model-x provider:provider-y has:media has:link",);
    const detailsCompiled = await compileMessageClauses(f.db, details.clauses, f.ownerId,);
    expect(
      (await searchMessages(f.db, "", { userId: f.ownerId, dsl: detailsCompiled.filter, },)).map((h,) => h.id),
    ).toEqual([f.actionMessageId,],);

    const dates = parseDsl("created:2026-01-01..2026-01-31 edited:>=2026-01-06",);
    const datesCompiled = await compileMessageClauses(f.db, dates.clauses, f.ownerId,);
    expect(
      (await searchMessages(f.db, "", { userId: f.ownerId, dsl: datesCompiled.filter, },)).map((h,) => h.id),
    ).toEqual([f.tavernMessageId,],);

    const badHas = parseDsl("has:bogus",);
    const badHasCompiled = await compileMessageClauses(f.db, badHas.clauses, f.ownerId,);
    expect(badHasCompiled.notices.map((n,) => n.code),).toEqual(["unresolved-value",],);
  });
});

describe("DSL predicate builders (raw SQL pushdown)", () => {
  test("asset predicates match the same visibility scope as the provider filter", async () => {
    const parsed = parseDsl("tag:tavern",);
    const { filter, } = await compileAssetClauses(f.db, parsed.clauses, f.ownerId,);
    const predicates = buildAssetDslPredicates(filter, f.ownerId,);
    expect(predicates.length,).toBe(filter.conditions.length,);

    let query = f.db.selectFrom("assets",).select("id",);
    for (const predicate of predicates) { query = query.where(predicate,); }
    const ids = (await query.execute()).map((row,) => row.id);
    expect(ids,).toContain(f.taggedGlobalId,);
    expect(ids,).toContain(f.taggedOwnId,);
    expect(ids,).not.toContain(f.taggedOtherId,);
  });

  test("message predicates select the rows the provider filter describes", async () => {
    const parsed = parseDsl("role:assistant",);
    const { filter, } = await compileMessageClauses(f.db, parsed.clauses, f.ownerId,);
    expect(filter,).toBeDefined();
    const predicates = buildMessageDslPredicates(filter!,);
    expect(predicates.length,).toBe(filter!.conditions.length,);

    const clause = sql.join(predicates, sql` AND `,);
    const { rows, } = await sql`SELECT m.id AS id FROM messages m WHERE ${clause}`.execute(f.db,);
    expect(rows.map((row,) => (row as { id: string }).id),).toContain(f.actionMessageId,);
  });
});
