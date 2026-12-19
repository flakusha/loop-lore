// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the importFromBytes seam: provenance lands in actors.settings.source,
 * and the upload path (no provenance) leaves settings unchanged.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { importFromBytes, } from "./handle";

function cardBytes(name: string,): Buffer {
  return Buffer.from(
    JSON.stringify({
      name,
      description: "Imported via bytes seam",
      personality: "bold",
      appearance: "Tall ranger",
      default_outfit: "travel-gear",
      outfits: [{ id: "travel-gear", name: "Travel Gear", descriptor: "Sturdy clothes", },],
      tags: ["fantasy",],
      extensions: {},
    },),
    "utf8",
  );
}

describe("importFromBytes", () => {
  let db: Kysely<DB>;
  let userId: string;

  beforeAll(async () => {
    ({ db, } = await createTestDb());
    await insertUsers(db, "bytes-seam-user", "Bytes Seam User",);
    userId = (await db.selectFrom("users",).select("id",).where("username", "=", "bytes-seam-user",)
      .executeTakeFirstOrThrow()).id;
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("stores provenance as settings.source", async () => {
    const provenance = {
      host: "chub.ai",
      remoteId: "123",
      url: "https://chub.ai/characters/123",
      fetchedAt: "2026-12-17T00:00:00.000Z",
    };

    const res = await importFromBytes(cardBytes("Seam Hero",), "hero.json", db, userId, undefined, provenance,);
    expect(res.status,).toBe(201,);
    const { id, } = (await res.json()) as { id: string };
    const row = await db.selectFrom("actors",).select("settings",).where("id", "=", id,).executeTakeFirstOrThrow();
    const settings = JSON.parse(row.settings ?? "{}",) as Record<string, unknown>;
    expect(settings.source,).toEqual(provenance,);
    expect(settings.tags,).toEqual(["fantasy",],);
  });

  test("omits settings.source without provenance", async () => {
    const res = await importFromBytes(cardBytes("Plain Hero",), "plain.json", db, userId,);
    expect(res.status,).toBe(201,);
    const { id, } = (await res.json()) as { id: string };
    const row = await db.selectFrom("actors",).select("settings",).where("id", "=", id,).executeTakeFirstOrThrow();
    const settings = JSON.parse(row.settings ?? "{}",) as Record<string, unknown>;
    expect("source" in settings,).toBe(false,);
  });
});
