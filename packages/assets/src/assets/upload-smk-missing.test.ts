// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * An upload into an encrypted chat must never silently land in public storage.
 *
 * `handleUpload` used to skip chat-key derivation whenever `getSmk()` returned
 * null, even though `config.encryption.serverEncryptionKey` was set: the
 * upload downgraded to `encryption_tier: "public"` and still answered 201.
 * With a configured encryption key and no initialized SMK the upload is now
 * refused with 500 and nothing is written.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import type { Config, } from "../../../../src/config/schema";
import { initSmk, } from "../../../../src/crypto/smk";
import type { DB, } from "../../../../src/db/schema";
import { createLogger, } from "../../../../src/logger";
import { createTestDb, } from "../../../../src/test-utils/create-test-db";
import { uid, } from "../../../../src/utils";
import { handleUpload, } from "./controller";

const VALID_HEX_KEY = "a".repeat(64,);

let db: Kysely<DB>;
let uploadDir: string;
let userId: string;

/**
 * @returns a multipart/form-data POST carrying a small PNG
 */
function uploadRequest(): Request {
  const form = new FormData();
  form.set("file", new File([new Uint8Array([1, 2, 3, 4,],),], "note.png", { type: "image/png", },),);

  return new Request("http://localhost/api/assets", { method: "POST", body: form, },);
}

/**
 * @param chatId - chat id forwarded to handleUpload
 */
async function upload(chatId: string | undefined,) {
  return await handleUpload({
    request: uploadRequest(),
    userId,
    database: db,
    uploadDir,
    maxFileSize: 10_000_000,
    chatId,
    config: {
      encryption: {
        serverEncryptionKey: VALID_HEX_KEY,
        required: false,
        compressThreshold: 128,
        compressAlgorithm: "gzip",
      },
    } as unknown as Config,
  },);
}

beforeAll(async () => {
  createLogger({ level: "error", },);
  // Deterministically clear the SMK: another suite in this process may have
  // initialized it, and this suite is specifically the "not initialized" state.
  await initSmk({ required: false, compressThreshold: 128, compressAlgorithm: "gzip", },);
  ({ db, } = await createTestDb());
  uploadDir = join(tmpdir(), `loop-lore-upload-smk-missing-${uid()}`,);
  userId = uid();
  await db
    .insertInto("users",)
    .values({
      id: userId,
      username: `u-${userId}`,
      display_name: "Uploader",
      role: "solo",
      status: "active",
      settings: "{}",
    },)
    .execute();
},);

afterAll(async () => {
  await db?.destroy();
},);

describe("handleUpload requires the SMK when encryption is configured", () => {
  test("a chat upload with no initialized SMK is a 500, not a public asset", async () => {
    const res = await upload(uid(),);

    expect(res.status,).toBe(500,);
    const rows = await db.selectFrom("assets",).select("id",).where("owner_id", "=", userId,).execute();
    expect(rows,).toHaveLength(0,);
  });
});
