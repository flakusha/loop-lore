// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Direct tests for registerGeneratedImageAsset. */
import { afterAll, beforeAll, expect, test, } from "bun:test";
import { mkdtempSync, rmSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import sharp from "sharp";
import { AssetLinkEntity, } from "../../../../src/db/enums";
import { createTestDb, } from "../../../../src/test-utils/create-test-db";
import { insertUsers, } from "../../../../src/test-utils/insert-helpers";
import { describePristine, } from "../../../../src/test-utils/pristine";
import { createAsset, } from "../assets/service/create";
import { makeMinimalPng, } from "../assets/test-helpers";
import { registerGeneratedImageAsset, } from "./register-generated-image-asset";

// Another test may replace createAsset process-wide; skip rather than assert a stub.
const describeReal = describePristine(createAsset, "createAsset",);

describeReal("registerGeneratedImageAsset", () => {
  let uploadDir: string;

  beforeAll(() => {
    uploadDir = mkdtempSync(join(tmpdir(), "ll-reg-img-",),);
  },);

  afterAll(() => {
    rmSync(uploadDir, { recursive: true, force: true, },);
  },);

  test("passes chat/message links through and maps the result", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "reg-owner", "Reg Owner",);
      const ownerId = (await db
        .selectFrom("users",)
        .select("id",)
        .where("username", "=", "reg-owner",)
        .executeTakeFirstOrThrow()).id;

      const result = await registerGeneratedImageAsset({
        database: db,
        uploadDir,
        buffer: makeMinimalPng(2, 2,),
        ownerId,
        mimeType: "image/png",
        filename: "out.png",
        altText: "ComfyUI demo: 2x2 png",
        links: [
          { entityType: AssetLinkEntity.Chat, entityId: "chat-1", label: "tpl", },
          { entityType: AssetLinkEntity.Message, entityId: "msg-1", label: "tpl", },
        ],
        perceptualHash: false,
      },);

      expect(result.filename,).toBe("out.png",);
      expect(result.mimeType,).toBe("image/png",);
      expect(result.url,).toBe(`/api/v1/assets/${result.id}/raw`,);
      expect(typeof result.id,).toBe("string",);
      expect(result.id.length > 0,).toBe(true,);

      const row = await db
        .selectFrom("assets",)
        .select(["filename", "mime_type", "alt_text", "owner_id", "content_hash",],)
        .where("id", "=", result.id,)
        .executeTakeFirstOrThrow();

      expect(row.filename,).toBe("out.png",);
      expect(row.mime_type,).toBe("image/png",);
      expect(row.alt_text,).toBe("ComfyUI demo: 2x2 png",);
      expect(row.owner_id,).toBe(ownerId,);
      expect(row.content_hash,).toBeNull();

      const links = await db
        .selectFrom("asset_links",)
        .select(["entity_type", "entity_id", "label",],)
        .where("asset_id", "=", result.id,)
        .orderBy("sort_order",)
        .execute();

      expect(links,).toEqual([
        { entity_type: "chat", entity_id: "chat-1", label: "tpl", },
        { entity_type: "message", entity_id: "msg-1", label: "tpl", },
      ],);
    } finally {
      sqlite.close();
    }
  });

  test("disables dedupe so identical bytes produce distinct assets", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "dup-owner", "Dup Owner",);
      const ownerId = (await db
        .selectFrom("users",)
        .select("id",)
        .where("username", "=", "dup-owner",)
        .executeTakeFirstOrThrow()).id;

      const opts = {
        database: db,
        uploadDir,
        buffer: makeMinimalPng(4, 4,),
        ownerId,
        mimeType: "image/png",
        filename: "same.png",
        altText: "repeat",
        links: [{ entityType: AssetLinkEntity.Chat, entityId: "chat-2", },],
        perceptualHash: false,
      };

      const first = await registerGeneratedImageAsset(opts,);
      const second = await registerGeneratedImageAsset({ ...opts, },);

      expect(first.id,).not.toBe(second.id,);
      expect(first.url,).toBe(`/api/v1/assets/${first.id}/raw`,);
      expect(second.url,).toBe(`/api/v1/assets/${second.id}/raw`,);
      expect(second.filename,).toBe("same.png",);
      expect(second.mimeType,).toBe("image/png",);

      const rows = await db
        .selectFrom("assets",)
        .select("id",)
        .where("id", "in", [first.id, second.id,],)
        .execute();

      expect(rows,).toHaveLength(2,);
    } finally {
      sqlite.close();
    }
  });

  test("passes mimeType, filename and perceptualHash independently", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "mime-owner", "Mime Owner",);
      const ownerId = (await db
        .selectFrom("users",)
        .select("id",)
        .where("username", "=", "mime-owner",)
        .executeTakeFirstOrThrow()).id;

      const buffer = await sharp({
        create: { width: 32, height: 32, channels: 3, background: { r: 120, g: 80, b: 40, }, },
      },).png().toBuffer();

      const result = await registerGeneratedImageAsset({
        database: db,
        uploadDir,
        buffer,
        ownerId,
        mimeType: "image/jpeg",
        filename: "honkbox-edit-x.0.jpg",
        altText: "Honkbox Upscale",
        links: [],
        perceptualHash: true,
      },);

      expect(result.filename,).toBe("honkbox-edit-x.0.jpg",);
      expect(result.mimeType,).toBe("image/jpeg",);
      expect(result.url,).toBe(`/api/v1/assets/${result.id}/raw`,);

      const row = await db
        .selectFrom("assets",)
        .select(["filename", "mime_type", "alt_text", "phash",],)
        .where("id", "=", result.id,)
        .executeTakeFirstOrThrow();

      expect(row.filename,).toBe("honkbox-edit-x.0.jpg",);
      expect(row.mime_type,).toBe("image/jpeg",);
      expect(row.alt_text,).toBe("Honkbox Upscale",);
      expect(row.phash,).not.toBeNull();
    } finally {
      sqlite.close();
    }
  });
},);
