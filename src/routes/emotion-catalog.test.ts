// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the read-only emotion catalog endpoint and `/emotions/types`
 * compatibility.
 */
import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { DEFAULT_EMOTIONS, } from "../characters/services/emotion-avatar-service/emotions";
import { EMOTION_ORDINAL, EmotionType, } from "../db/enums";
import type { DB, } from "../db/schema";
import { characterEmotionAvatarsRoutes, } from "./character-emotion-avatars";

interface CatalogEntryBody {
  key: string;
  label: string;
  intent: string;
  defaultForBatch: boolean;
  enabled: boolean;
}

/**
 * @param userId
 * @returns Test app mounted at the production v1 prefix
 */
function makeApp(userId?: string,) {
  const app = new Elysia({ name: "test-emotion-catalog", },);
  if (userId) {
    app.derive(() => ({ userId, userRole: "user", t: (key: string,) => `t:${key}`, }));
  }

  // The catalog route is read-only and never touches the database.
  const db = {} as unknown as Kysely<DB>;
  return app.use(characterEmotionAvatarsRoutes({ database: db, }, "/api/v1",),) as unknown as Elysia;
}

describe("GET /api/v1/emotions/catalog", () => {
  test("requires auth", async () => {
    const res = await makeApp().handle(
      new Request("http://localhost/api/v1/emotions/catalog",),
    );

    expect(res.status,).toBe(401,);
  });

  test("returns the 18 emotions in stable ordinal order", async () => {
    const res = await makeApp("user",).handle(
      new Request("http://localhost/api/v1/emotions/catalog",),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as CatalogEntryBody[];
    expect(body.length,).toBe(18,);
    const expectedKeys = Object.values(EmotionType,).sort(
      (a, b,) => EMOTION_ORDINAL[a] - EMOTION_ORDINAL[b],
    );

    expect(body.map((entry,) => entry.key),).toEqual(expectedKeys,);
    for (const entry of body) {
      expect(entry.label,).toBe(entry.key.charAt(0,).toUpperCase() + entry.key.slice(1,),);
      expect(typeof entry.intent,).toBe("string",);
      expect(entry.intent.length,).toBeGreaterThan(0,);
      expect(typeof entry.defaultForBatch,).toBe("boolean",);
      expect(entry.enabled,).toBe(true,);
    }
  });

  test("flags exactly the 8 defaultForBatch emotions matching DEFAULT_EMOTIONS", async () => {
    const res = await makeApp("user",).handle(
      new Request("http://localhost/api/v1/emotions/catalog",),
    );

    const body = await res.json() as CatalogEntryBody[];
    const flagged = body
      .filter((entry,) => entry.defaultForBatch)
      .map((entry,) => entry.key)
      .sort();

    expect(flagged,).toEqual([...DEFAULT_EMOTIONS,].sort(),);
    expect(flagged.length,).toBe(8,);
  });
});

describe("GET /api/v1/emotions/types", () => {
  test("response stays byte-compatible", async () => {
    const res = await makeApp("user",).handle(
      new Request("http://localhost/api/v1/emotions/types",),
    );

    expect(res.status,).toBe(200,);
    const expected = Object.values(EmotionType,).map((emotion,) => ({
      value: emotion,
      displayName: emotion.charAt(0,).toUpperCase() + emotion.slice(1,),
    }));

    expect(await res.text(),).toBe(JSON.stringify(expected,),);
  });
});
