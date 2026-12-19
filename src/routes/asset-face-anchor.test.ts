// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route tests for GET /api/assets/:id/face-anchor: auth, ownership, and the
 * ok/no-face/unavailable response mapping. The detector is injected, so no
 * provider or network is touched.
 */
import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import type { Config, } from "../../src/config/schema";
import { createConfigSchema, } from "../../src/config/schema-class";
import { AssetType, } from "../../src/db/enums";
import type { DB, } from "../../src/db/schema";
import { createTestDb, } from "../../src/test-utils/create-test-db";
import { insertAssets, insertUsers, } from "../../src/test-utils/insert-helpers";
import { assetFaceAnchorRoutes, type FaceAnchorDetector, } from "./asset-face-anchor";

const OWNER_ID = randomUUID();
const OUTSIDER_ID = randomUUID();
const ASSET_ID = randomUUID();

function makeApp(db: Kysely<DB>, userId: string | null, detect: FaceAnchorDetector,) {
  const config = createConfigSchema().defaults as Config;
  return new Elysia()
    .derive(() => ({ userId, userRole: "user", }))
    .use(assetFaceAnchorRoutes({ database: db, config, }, "/api", detect,),);
}

const okDetector: FaceAnchorDetector = async () => ({
  status: "ok",
  suggestion: { x: 0.25, y: 0.75, source: "vision-model", },
});

const unavailableDetector: FaceAnchorDetector = async () => ({
  status: "unavailable",
  reason: "No captioning/vision model configured",
});

const noFaceDetector: FaceAnchorDetector = async () => ({ status: "no-face", });

async function seed(): Promise<Kysely<DB>> {
  const { db, } = await createTestDb();
  await insertUsers(db, `owner-${OWNER_ID}`, "Owner", { id: OWNER_ID, } as never,);
  await insertUsers(db, `out-${OUTSIDER_ID}`, "Outsider", { id: OUTSIDER_ID, } as never,);
  await insertAssets(db, OWNER_ID, "face.png", "image/png", AssetType.Image, 1024, "/tmp/face.png", {
    id: ASSET_ID,
  } as never,);

  return db;
}

describe("GET /api/assets/:id/face-anchor", () => {
  test("401 for anonymous callers", async () => {
    const db = await seed();
    const res = await makeApp(db, null, okDetector,).handle(
      new Request(`http://localhost/api/assets/${ASSET_ID}/face-anchor`,),
    );

    expect(res.status,).toBe(401,);
    await db.destroy();
  });

  test("404 for an outsider or a missing asset", async () => {
    const db = await seed();
    const outsider = await makeApp(db, OUTSIDER_ID, okDetector,).handle(
      new Request(`http://localhost/api/assets/${ASSET_ID}/face-anchor`,),
    );

    expect(outsider.status,).toBe(404,);
    const missing = await makeApp(db, OWNER_ID, okDetector,).handle(
      new Request(`http://localhost/api/assets/${randomUUID()}/face-anchor`,),
    );

    expect(missing.status,).toBe(404,);
    await db.destroy();
  });

  test("returns the suggestion for the owner", async () => {
    const db = await seed();
    const res = await makeApp(db, OWNER_ID, okDetector,).handle(
      new Request(`http://localhost/api/assets/${ASSET_ID}/face-anchor`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { x: number; y: number; source: string };
    expect(body.x,).toBe(0.25,);
    expect(body.y,).toBe(0.75,);
    expect(body.source,).toBe("vision-model",);
    await db.destroy();
  });

  test("maps a no-face detector to 422", async () => {
    const db = await seed();
    const res = await makeApp(db, OWNER_ID, noFaceDetector,).handle(
      new Request(`http://localhost/api/assets/${ASSET_ID}/face-anchor`,),
    );

    expect(res.status,).toBe(422,);
    const body = (await res.json()) as { unavailable: boolean; error: string };
    expect(body.unavailable,).toBe(true,);
    expect(body.error,).toContain("No face detected",);
    await db.destroy();
  });

  test("maps an unavailable detector to 503", async () => {
    const db = await seed();
    const res = await makeApp(db, OWNER_ID, unavailableDetector,).handle(
      new Request(`http://localhost/api/assets/${ASSET_ID}/face-anchor`,),
    );

    expect(res.status,).toBe(503,);
    const body = (await res.json()) as { unavailable: boolean; error: string };
    expect(body.unavailable,).toBe(true,);
    expect(body.error,).toContain("No captioning/vision model",);
    await db.destroy();
  });
});
