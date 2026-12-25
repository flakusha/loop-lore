// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Face-anchor reply parsing: JSON embedded in prose, clamping, and the
 * null/no-face contract. Pure function, no model or network.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { mkdtemp, rm, writeFile, } from "node:fs/promises";
import { join, } from "node:path";
import { getAsset, } from "../assets/service";
import type { AssetRecord, } from "../assets/service";
import type { Config, } from "../config/schema";
import { createConfigSchema, } from "../config/schema-class";
import { ModelRole, } from "../db/enums";
import type { DB, } from "../db/schema";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertAssets, insertModelRoleOverrides, insertUsers, } from "../test-utils/insert-helpers";
import { appTmpRoot, } from "../test-utils/tmp-root";
import { detectFaceAnchor, parseFaceAnchorReply, } from "./face-anchor";
import { registerProvider, unregisterProvider, } from "./providers/registry";
import type { GenerateRequest, GenerateResponse, LLMProvider, } from "./providers/types";

describe("parseFaceAnchorReply", () => {
  test("extracts an embedded JSON object", () => {
    expect(parseFaceAnchorReply('Sure: {"x": 0.25, "y": 0.75}',),).toEqual({
      x: 0.25,
      y: 0.75,
      source: "vision-model",
    },);
  });

  test("clamps out-of-range coordinates", () => {
    expect(parseFaceAnchorReply('{"x": -1, "y": 2}',),).toEqual({ x: 0, y: 1, source: "vision-model", },);
  });

  test("rejects a no-face reply", () => {
    expect(parseFaceAnchorReply('{"x": null, "y": null}',),).toBeNull();
  });

  test("rejects malformed or non-finite values", () => {
    expect(parseFaceAnchorReply("no json here",),).toBeNull();
    expect(parseFaceAnchorReply('{"x": "0.5", "y": 0.5}',),).toBeNull();
    expect(parseFaceAnchorReply("{not json}",),).toBeNull();
  });
});

describe("detectFaceAnchor", () => {
  const PROVIDER = `face-anchor-stub-${randomUUID()}`;
  const MODEL = "face-anchor-vision";
  let db: Kysely<DB>;
  let uploadDir: string;
  let config: Config;
  let asset: AssetRecord;
  let missingAsset: AssetRecord;
  let reply = "";
  let throwOnComplete = false;

  function makeProvider(): LLMProvider {
    const response = (): GenerateResponse => ({
      content: reply,
      finishReason: "stop",
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, },
    });

    return {
      capabilities: {
        type: "openai-compatible",
        label: "Face stub",
        text: true,
        image: true,
        embeddings: false,
        streaming: false,
        tools: false,
        thinking: false,
      },
      complete: async (_req: GenerateRequest,) => {
        if (throwOnComplete) { throw new Error("provider exploded",); }
        return response();
      },
      stream: async (_req: GenerateRequest, _handler: never,) => response(),
      healthCheck: async () => ({ status: "ok", model: MODEL, }),
      listModels: async () => [],
    };
  }

  async function fixtureAsset(owner: string, filename: string,): Promise<AssetRecord> {
    const id = await insertAssets(db, owner, filename, "image/png", "image", 4, filename, {
      id: randomUUID() as never,
    },);

    const row = await getAsset(db, id,);
    if (!row) { throw new Error("asset fixture missing",); }
    return row;
  }

  beforeAll(async () => {
    ({ db, } = await createTestDb());
    registerProvider(PROVIDER, makeProvider(),);

    const owner = randomUUID();
    await insertUsers(db, `face-${owner}`, "Face Owner", { id: owner, } as never,);

    uploadDir = await mkdtemp(join(appTmpRoot("test",), "face-anchor-",),);
    await writeFile(join(uploadDir, "face.png",), Buffer.from([0x89, 0x50, 0x4e, 0x47,],),);

    const defaults = createConfigSchema().defaults as Config;
    config = { ...defaults, assets: { ...defaults.assets, uploadDir, }, };

    asset = await fixtureAsset(owner, "face.png",);
    missingAsset = await fixtureAsset(owner, "gone.png",);
    await insertModelRoleOverrides(db, PROVIDER, MODEL, { role: ModelRole.Captioning, },);
  },);

  afterAll(async () => {
    unregisterProvider(PROVIDER,);
    await rm(uploadDir, { recursive: true, force: true, },);
  },);

  test("returns a clamped anchor from the vision model", async () => {
    reply = 'Face at {"x": 0.25, "y": 1.8}';
    throwOnComplete = false;

    const result = await detectFaceAnchor({ database: db, config, asset, },);

    expect(result,).toEqual({ status: "ok", suggestion: { x: 0.25, y: 1, source: "vision-model", }, },);
  });

  test("reports no-face when the reply has no anchor", async () => {
    reply = "I could not find a face.";

    expect(await detectFaceAnchor({ database: db, config, asset, },),).toEqual({ status: "no-face", },);
  });

  test("reports unavailable when the model call throws", async () => {
    throwOnComplete = true;
    try {
      expect(await detectFaceAnchor({ database: db, config, asset, },),).toEqual({
        status: "unavailable",
        reason: "Vision model call failed",
      },);
    } finally {
      throwOnComplete = false;
    }
  });

  test("reports unavailable when the asset bytes are missing", async () => {
    expect(await detectFaceAnchor({ database: db, config, asset: missingAsset, },),).toEqual({
      status: "unavailable",
      reason: "Asset image bytes unavailable",
    },);
  });

  test("reports unavailable when the vision provider is not registered", async () => {
    await db.deleteFrom("model_role_overrides",).where("role", "=", ModelRole.Captioning,).execute();
    await insertModelRoleOverrides(db, "face-anchor-unregistered", "m", { role: ModelRole.Captioning, },);
    try {
      expect(await detectFaceAnchor({ database: db, config, asset, },),).toEqual({
        status: "unavailable",
        reason: "Vision provider unavailable",
      },);
    } finally {
      await db.deleteFrom("model_role_overrides",).where("role", "=", ModelRole.Captioning,).execute();
      await insertModelRoleOverrides(db, PROVIDER, MODEL, { role: ModelRole.Captioning, },);
    }
  });
});
