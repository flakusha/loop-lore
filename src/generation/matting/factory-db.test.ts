// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeAll, expect, test, } from "bun:test";
import { setConfig, } from "../../admin/config";
import type { Config, } from "../../config/schema";
import { initSmk, } from "../../crypto/smk";
import {
  serverProviderDescriptorKey,
  serverProviderSecretKey,
} from "../../generation/providers/server-provider-store";
import { createTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { resolveMattingProvider, } from "./factory";

const STORED_BASE = "https://stored-honkbox.example.com/v1";

let fixture: TestDb;
let db: TestDb["db"];

beforeAll(async () => {
  fixture = await createTestDb();
  db = fixture.db;
  await initSmk({
    serverEncryptionKey: "f".repeat(64,),
    required: false,
    compressThreshold: 1024,
    compressAlgorithm: "gzip",
  },);

  await setConfig(
    db,
    serverProviderDescriptorKey("honkbox",),
    JSON.stringify({
      name: "honkbox",
      label: "honkbox",
      baseUrl: STORED_BASE,
      model: "demo",
      allowedHosts: ["stored-honkbox.example.com",],
      timeout: 30000,
      retries: 3,
      allowUserApiKey: true,
      setDefault: false,
    },),
  );

  await setConfig(db, serverProviderSecretKey("honkbox",), "sk-seeded",);
},);

afterAll(async () => {
  await fixture.sqlite.close();
},);

test("resolveMattingProvider uses stored honkbox provider when db is provided", async () => {
  const config = {
    generation: { matting: { backend: "honkbox", timeoutMs: 1000, }, providers: { sd: [], }, },
  } as unknown as Config;

  const provider = await resolveMattingProvider(config, undefined, db,);
  expect(provider,).not.toBeNull();
});
