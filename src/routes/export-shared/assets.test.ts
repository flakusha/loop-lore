// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Containment regression tests for `exportAssetsToZip`
 * (finding from the nc-security-regression-redos-paths lane).
 *
 * `assets.storage_path` is DB-controlled. Contract (mirroring
 * `getAssetFilePath` / `isWithinReal` in the asset service): a row whose
 * storage path — directly or through an in-root symlink — resolves outside
 * the configured storage root is SKIPPED with an `outside_storage_root`
 * reason; the export still succeeds and the other assets are still exported.
 * Without a storage root the exporter fails closed (reads nothing).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import JSZip from "jszip";
import type { Kysely, } from "kysely";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { uid, } from "../../utils";
import { exportAssetsToZip, OUTSIDE_STORAGE_ROOT, } from "./assets";
import type { ExportContext, } from "./types";

const SENTINEL_BODY = "TOP-SECRET-OUTSIDE-STORAGE-ROOT";

describe("exportAssetsToZip — storage-root containment", () => {
  let db: Kysely<DB>;
  let userId: string;
  let parent: string;
  let root: string;
  let outside: string;
  let zip: JSZip;
  let ctx: ExportContext;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    userId = uid();
    parent = mkdtempSync(join(tmpdir(), "export-containment-",),);
    root = join(parent, "uploads",);
    mkdirSync(root, { recursive: true, },);
    outside = join(parent, "outside-secret.txt",);
    writeFileSync(outside, SENTINEL_BODY,);

    await db
      .insertInto("users",)
      .values({
        id: userId,
        username: `user-${userId}`,
        display_name: "Test User",
        role: "solo",
        status: "active",
        settings: "{}",
      },)
      .execute();
  },);

  beforeEach(async () => {
    // Rows accumulate across cases; each test asserts per-run counts.
    await db.deleteFrom("assets",).execute();
  },);

  /** Fresh zip + ctx bound to the shared root; one row inserted per call. */
  function makeCtx(storagePath: string, filename = "pic.png",): Promise<string> {
    zip = new JSZip();
    ctx = {
      database: db,
      userId,
      zip,
      checksums: {},
      format: "json",
      counts: {},
      requestId: "export-req-1",
      config: { assets: { uploadDir: root, }, } as unknown as Config,
    };

    const assetId = uid();
    return db
      .insertInto("assets",)
      .values({
        id: assetId,
        owner_id: userId,
        filename,
        mime_type: "image/png",
        asset_type: "image",
        size_bytes: 5,
        storage_path: storagePath,
        storage_backend: "local",
        visibility: "private",
      },)
      .execute()
      .then(() => assetId);
  }

  afterAll(async () => {
    rmSync(parent, { recursive: true, force: true, },);
    await db.destroy();
  },);

  test("a normal in-root asset is exported with its checksum", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5,],);
    writeFileSync(join(root, "pic.png",), bytes,);
    const assetId = await makeCtx(join(root, "pic.png",),);
    await exportAssetsToZip(ctx,);

    expect(ctx.counts.assets,).toBe(1,);
    const key = `assets/${assetId}-pic.png`;
    expect(ctx.checksums[key],).toMatch(/^sha256:[0-9a-f]{64}$/,);
    expect(zip.file(key,),).not.toBeNull();
  });

  test("a `..` storage path that still resolves inside the root is exported", async () => {
    mkdirSync(join(root, "sub",), { recursive: true, },);
    writeFileSync(join(root, "inner.png",), new Uint8Array([9,],),);
    const assetId = await makeCtx(join(root, "sub", "..", "inner.png",), "inner.png",);
    await exportAssetsToZip(ctx,);

    expect(ctx.counts.assets,).toBe(1,);
    expect(zip.file(`assets/${assetId}-inner.png`,),).not.toBeNull();
  });

  test("a row pointing OUTSIDE the root is skipped, not leaked into the zip", async () => {
    await makeCtx(outside,);
    await exportAssetsToZip(ctx,);

    expect(ctx.counts.assets,).toBe(0,);
    expect(Object.keys(zip.files,).filter((n,) => !zip.files[n]!.dir),).toEqual([],);
    for (const name of Object.keys(zip.files,)) {
      const content = await zip.files[name]!.async("string",).catch(() => "");
      expect(content.includes(SENTINEL_BODY,),).toBe(false,);
    }

    // The explicit skip reason exists for observability (asserted via the
    // exported constant the logger warning carries).
    expect(OUTSIDE_STORAGE_ROOT,).toBe("outside_storage_root",);
  });

  test("an in-root symlink targeting the outside sentinel is skipped too", async () => {
    const link = join(root, "escape.png",);
    try {
      symlinkSync(outside, link,);
    } catch {
      // Windows without privileges cannot symlink; the direct-outside test
      // above already covers the containment contract there.
      return;
    }

    const assetId = await makeCtx(link,);
    await exportAssetsToZip(ctx,);

    expect(ctx.counts.assets,).toBe(0,);
    expect(zip.file(`assets/${assetId}-pic.png`,),).toBeNull();
    let leaked = false;
    for (const name of Object.keys(zip.files,)) {
      const content = await zip.files[name]!.async("string",).catch(() => "");
      if (content.includes(SENTINEL_BODY,)) { leaked = true; }
    }

    expect(leaked,).toBe(false,);
  });

  test("a skipped row does not block a sibling in-root asset in the same export", async () => {
    writeFileSync(join(root, "good.png",), new Uint8Array([7, 7,],),);
    await makeCtx(outside, "evil.png",);
    const goodId = uid();
    await db.insertInto("assets",).values({
      id: goodId,
      owner_id: userId,
      filename: "good.png",
      mime_type: "image/png",
      asset_type: "image",
      size_bytes: 2,
      storage_path: join(root, "good.png",),
      storage_backend: "local",
      visibility: "private",
    },).execute();

    await exportAssetsToZip(ctx,);
    expect(ctx.counts.assets,).toBe(1,);
    expect(zip.file(`assets/${goodId}-good.png`,),).not.toBeNull();
  });

  test("no storage root in config fails closed: nothing is read", async () => {
    const bytes = new Uint8Array([1,],);
    writeFileSync(join(root, "noread.png",), bytes,);
    await makeCtx(join(root, "noread.png",),);
    ctx.config = undefined;

    await exportAssetsToZip(ctx,);
    expect(ctx.counts.assets,).toBe(0,);
    expect(Object.keys(zip.files,).filter((n,) => !zip.files[n]!.dir),).toEqual([],);
  });
});
