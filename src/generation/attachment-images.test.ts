// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for src/generation/attachment-images.ts — chat image attachments
 * reaching the provider inline `images` contract.
 *
 * Resource contract: one fresh in-memory DB per suite via createTestDb; byte
 * loading is injected (no disk access), so no upload-dir fixtures exist.
 */
import { afterEach, beforeEach, describe, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { AssetVisibility, } from "../db/enums-content";
import type { DB, } from "../db/schema";

import type { ChatKey, } from "../crypto";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import {
  attachHistoryImages,
  MAX_VISION_HISTORY_MESSAGES,
  resolveSupportsVision,
} from "./attachment-images";
import type { AssetByteLoader, } from "./attachment-images";
import type { GenerationMessage, } from "./gen-types-options";

let fixture: TestDb;
let db: Kysely<DB>;

beforeEach(async () => {
  fixture = await createTestDb();
  db = fixture.db;
  await db.insertInto("users",).values({
    id: "user-1",
    username: "owner",
    display_name: "Owner",
  },).execute();

  await db.insertInto("users",).values({
    id: "user-2",
    username: "other",
    display_name: "Other",
  },).execute();

  await db.insertInto("chats",).values({
    id: "chat-1",
    name: "Vision Chat",
    type: "direct",
    mode: "direct",
    created_by: "user-1",
  },).execute();

  await db.insertInto("actors",).values({
    id: "actor-1",
    actor_type: "character",
    display_name: "Lyra",
    agent_type: "ai",
    settings: "{}",
    row_version: 0,
    import_spec: "{}",
  },).execute();
},);

afterEach(async () => {
  await destroyTestDb(fixture,);
},);

/** Seed an asset row. */
async function seedAsset(
  id: string,
  overrides: Partial<{
    mime_type: string;
    owner_id: string;
    visibility: string;
    encryption_tier: string;
    encrypted_key_id: string | null;
  }> = {},
): Promise<void> {
  const visibility = (overrides.visibility ?? "private") as AssetVisibility;
  await db.insertInto("assets",).values({
    id,
    owner_id: overrides.owner_id ?? "user-1",
    filename: `${id}.png`,
    mime_type: overrides.mime_type ?? "image/png",
    asset_type: overrides.mime_type?.startsWith("image/",) === false ? "audio" : "image",
    size_bytes: 1024,
    storage_path: `/test/${id}.png`,
    visibility,
    encryption_tier: overrides.encryption_tier ?? "public",
    encrypted_key_id: overrides.encrypted_key_id ?? null,
  },).execute();
}

/** Seed a message row carrying the given attachment JSON. */
async function seedMessage(id: string, attachments: unknown,): Promise<void> {
  await db.insertInto("messages",).values({
    id,
    chat_id: "chat-1",
    actor_id: "actor-1",
    role: "user",
    content: `content of ${id}`,
    attachments: attachments === undefined ? null : JSON.stringify(attachments,),
  },).execute();
}

function loaderReturning(byAsset: Record<string, string>,): AssetByteLoader {
  return mock((assetId: string,) => {
    const data = byAsset[assetId];
    if (data === undefined) { return Promise.resolve(null,); }
    return Promise.resolve(Buffer.from(data, "utf8",),);
  },);
}

describe("attachHistoryImages", () => {
  test("seam: two-message history with one image attachment yields images only on that message", async () => {
    await seedAsset("asset-2",);
    await seedMessage("msg-1", undefined,);
    await seedMessage("msg-2", [{ assetId: "asset-2", order: 0, },],);

    const load = loaderReturning({ "asset-2": "png-bytes", },);
    const messages: GenerationMessage[] = [
      { id: "msg-1", role: "user", content: "content of msg-1", },
      { id: "msg-2", role: "user", content: "content of msg-2", },
    ];

    const out = await attachHistoryImages({
      database: db,
      messages,
      chatId: "chat-1",
      uploadDir: "/unused",
      supportsVision: true,
      userId: "user-1",
      loadAssetBytes: load,
    },);

    expect(out[0]?.images,).toBeUndefined();
    expect(out[1]?.images,).toEqual([
      { mediaType: "image/png", base64: Buffer.from("png-bytes", "utf8",).toString("base64",), },
    ],);

    expect(load,).toHaveBeenCalledTimes(1,);
  });

  test("non-image attachment is skipped silently", async () => {
    await seedAsset("asset-audio", { mime_type: "audio/mpeg", },);
    await seedMessage("msg-1", [{ assetId: "asset-audio", order: 0, },],);

    const out = await attachHistoryImages({
      database: db,
      messages: [{ id: "msg-1", role: "user", content: "hi", },],
      chatId: "chat-1",
      uploadDir: "/unused",
      supportsVision: true,
      userId: "user-1",
      loadAssetBytes: loaderReturning({ "asset-audio": "ogg", },),
    },);

    expect(out[0]?.images,).toBeUndefined();
  });

  test("supports_vision=false attaches no images and never loads bytes", async () => {
    await seedAsset("asset-1",);
    await seedMessage("msg-1", [{ assetId: "asset-1", order: 0, },],);

    const load = loaderReturning({ "asset-1": "x", },);
    const out = await attachHistoryImages({
      database: db,
      messages: [{ id: "msg-1", role: "user", content: "hi", },],
      chatId: "chat-1",
      uploadDir: "/unused",
      supportsVision: false,
      userId: "user-1",
      loadAssetBytes: load,
    },);

    expect(out[0]?.images,).toBeUndefined();
    expect(load,).not.toHaveBeenCalled();
  });

  test("missing asset row is skipped without throwing", async () => {
    await seedMessage("msg-1", [{ assetId: "asset-gone", order: 0, },],);

    const out = await attachHistoryImages({
      database: db,
      messages: [{ id: "msg-1", role: "user", content: "hi", },],
      chatId: "chat-1",
      uploadDir: "/unused",
      supportsVision: true,
      userId: "user-1",
      loadAssetBytes: loaderReturning({},),
    },);

    expect(out[0]?.images,).toBeUndefined();
  });

  test("unreadable asset (loader throws) is skipped without throwing the turn", async () => {
    await seedAsset("asset-1",);
    await seedMessage("msg-1", [{ assetId: "asset-1", order: 0, },],);

    const out = await attachHistoryImages({
      database: db,
      messages: [{ id: "msg-1", role: "user", content: "hi", },],
      chatId: "chat-1",
      uploadDir: "/unused",
      supportsVision: true,
      userId: "user-1",
      loadAssetBytes: () => Promise.reject(new Error("disk on fire",),),
    },);

    expect(out[0]?.images,).toBeUndefined();
  });

  test("count cap keeps only the most recent messages with images", async () => {
    for (let i = 1; i <= 6; i++) {
      await seedAsset(`asset-${i}`,);
      await seedMessage(`msg-${i}`, [{ assetId: `asset-${i}`, order: 0, },],);
    }

    const messages: GenerationMessage[] = Array.from(
      { length: 6, },
      (_, i,) => ({ id: `msg-${i + 1}`, role: "user" as const, content: `c${i + 1}`, }),
    );

    const out = await attachHistoryImages({
      database: db,
      messages,
      chatId: "chat-1",
      uploadDir: "/unused",
      supportsVision: true,
      userId: "user-1",
      loadAssetBytes: loaderReturning(
        Object.fromEntries(Array.from({ length: 6, }, (_, i,) => [`asset-${i + 1}`, "b",],),),
      ),
    },);

    for (let i = 1; i <= 6; i++) {
      const shouldHave = i > 6 - MAX_VISION_HISTORY_MESSAGES;
      expect(out[i - 1]?.images !== undefined,).toBe(shouldHave,);
    }
  });

  test("private asset of another user is skipped; own private asset included", async () => {
    await seedAsset("asset-other", { owner_id: "user-2", },);
    await seedAsset("asset-mine", { owner_id: "user-1", },);
    await seedMessage("msg-1", [{ assetId: "asset-other", order: 0, },],);
    await seedMessage("msg-2", [{ assetId: "asset-mine", order: 0, },],);

    const out = await attachHistoryImages({
      database: db,
      messages: [
        { id: "msg-1", role: "user", content: "a", },
        { id: "msg-2", role: "user", content: "b", },
      ],
      chatId: "chat-1",
      uploadDir: "/unused",
      supportsVision: true,
      userId: "user-1",
      loadAssetBytes: loaderReturning({ "asset-other": "x", "asset-mine": "y", },),
    },);

    expect(out[0]?.images,).toBeUndefined();
    expect(out[1]?.images,).toBeDefined();
  });

  test("shared asset of another user is included", async () => {
    await seedAsset("asset-shared", { owner_id: "user-2", visibility: "shared", },);
    await seedMessage("msg-1", [{ assetId: "asset-shared", order: 0, },],);

    const out = await attachHistoryImages({
      database: db,
      messages: [{ id: "msg-1", role: "user", content: "a", },],
      chatId: "chat-1",
      uploadDir: "/unused",
      supportsVision: true,
      userId: "user-1",
      loadAssetBytes: loaderReturning({ "asset-shared": "x", },),
    },);

    expect(out[0]?.images,).toBeDefined();
  });

  test("encrypted asset passes a derived chat key to the loader", async () => {
    await seedAsset("asset-enc", { encryption_tier: "chat", encrypted_key_id: "key-1", },);
    await seedMessage("msg-1", [{ assetId: "asset-enc", order: 0, },],);

    // The production loader throws "Chat key required" when no key is
    // derivable — that path is the unreadable-asset skip case (tested above).
    // Here the key derivation succeeds, so the loader must receive it.
    let seenKey: unknown;
    const load = mock((_assetId: string, chatKey?: ChatKey,) => {
      seenKey = chatKey;
      return Promise.resolve(Buffer.from("plain",),);
    },);

    const out = await attachHistoryImages({
      database: db,
      messages: [{ id: "msg-1", role: "user", content: "a", },],
      chatId: "chat-1",
      uploadDir: "/unused",
      supportsVision: true,
      userId: "user-1",
      loadAssetBytes: load,
    },);

    expect(seenKey,).toBeDefined();
    expect(out[0]?.images,).toBeDefined();
  });

  test("budget cap excludes payloads that would exceed MAX_PROMPT_TOTAL_CHARS", async () => {
    await seedAsset("asset-big",);
    await seedMessage("msg-1", [{ assetId: "asset-big", order: 0, },],);

    // 100_000 bytes → ~133k base64 chars, over the 128k total-char budget.
    const out = await attachHistoryImages({
      database: db,
      messages: [{ id: "msg-1", role: "user", content: "a", },],
      chatId: "chat-1",
      uploadDir: "/unused",
      supportsVision: true,
      userId: "user-1",
      loadAssetBytes: () => Promise.resolve(Buffer.alloc(100_000,),),
    },);

    expect(out[0]?.images,).toBeUndefined();
  });

  test("corrupt attachments JSON is skipped without throwing", async () => {
    await db.insertInto("messages",).values({
      id: "msg-bad",
      chat_id: "chat-1",
      actor_id: "actor-1",
      role: "user",
      content: "a",
      attachments: "{not json",
    },).execute();

    const out = await attachHistoryImages({
      database: db,
      messages: [{ id: "msg-bad", role: "user", content: "a", },],
      chatId: "chat-1",
      uploadDir: "/unused",
      supportsVision: true,
      userId: "user-1",
      loadAssetBytes: loaderReturning({},),
    },);

    expect(out[0]?.images,).toBeUndefined();
  });
});

describe("resolveSupportsVision", () => {
  test("capability row with supports_vision=1 resolves true; missing row fails closed", async () => {
    await db.insertInto("model_capabilities",).values({
      id: "cap-1",
      provider_id: "openai",
      model_id: "gpt-4o",
      supports_vision: 1,
      last_seen: new Date().toISOString(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },).execute();

    expect(await resolveSupportsVision(db, "openai", "gpt-4o",),).toBe(true,);
    expect(await resolveSupportsVision(db, "openai", "gpt-4o-mini",),).toBe(false,);
  });
});
