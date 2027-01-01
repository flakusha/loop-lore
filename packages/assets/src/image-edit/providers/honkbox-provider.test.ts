// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Payload parity with honkbox `routes/images_edit.rs:63-99,252`.
 * No sockets: the form builder is pure and the transport is injectable.
 */
import { describe, expect, it, } from "bun:test";
import { mkdtempSync, rmSync, } from "node:fs";
import { join, } from "node:path";
import sharp from "sharp";
import { AssetLinkEntity, AssetType, } from "../../../../../src/db/enums";
import { parseHonkboxCapabilities, } from "../../../../../src/integrations/honkbox";
import { createTestDb, } from "../../../../../src/test-utils/create-test-db";
import { insertUsers, } from "../../../../../src/test-utils/insert-helpers";
import { describePristine, } from "../../../../../src/test-utils/pristine";
import { createAsset, } from "../../assets/service/create";
import { makeMinimalPng, } from "../../assets/test-helpers";
import type { ImageEditRequest, WorkflowTemplate, } from "../types";
import {
  buildHonkboxEditForm,
  HonkboxEditProvider,
} from "./honkbox-provider";

const png = (name: string,) =>
  new Blob([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, name.length,],),], { type: "image/png", },);

describe("buildHonkboxEditForm", () => {
  it("sends image + mask PNG parts and every documented sampling field", async () => {
    const image = png("source",);
    const mask = png("mask!",);
    const form = buildHonkboxEditForm({
      image,
      mask,
      params: {
        prompt: "make the sky dramatic",
        negative_prompt: "blurry, watermark",
        model: "sdxl",
        strength: 0.55,
        size: "1024x1024",
        sampler: "euler_a",
        scheduler: "karras",
        cfg_scale: 7.5,
        steps: 28,
        seed: 12345,
        output_format: "png",
        unknown_template_field: "ignored",
      },
    },);

    const imagePart = form.get("image",) as File;
    const maskPart = form.get("mask",) as File;
    expect(imagePart.name,).toBe("image.png",);
    expect(imagePart.type,).toBe("image/png",);
    expect(await imagePart.arrayBuffer(),).toEqual(await image.arrayBuffer(),);
    expect(maskPart.name,).toBe("mask.png",);
    expect(maskPart.type,).toBe("image/png",);
    expect(await maskPart.arrayBuffer(),).toEqual(await mask.arrayBuffer(),);

    expect(form.get("prompt",),).toBe("make the sky dramatic",);
    expect(form.get("negative_prompt",),).toBe("blurry, watermark",);
    expect(form.get("model",),).toBe("sdxl",);
    expect(form.get("strength",),).toBe("0.55",);
    expect(form.get("size",),).toBe("1024x1024",);
    expect(form.get("sampler",),).toBe("euler_a",);
    expect(form.get("scheduler",),).toBe("karras",);
    expect(form.get("cfg_scale",),).toBe("7.5",);
    expect(form.get("steps",),).toBe("28",);
    expect(form.get("seed",),).toBe("12345",);
    expect(form.get("output_format",),).toBe("png",);
    expect(form.has("unknown_template_field",),).toBe(false,);
  });

  it("maps LoRA path -> slug with strength for the honkbox catalog", () => {
    const form = buildHonkboxEditForm({
      image: png("source",),
      params: {
        prompt: "lora test",
        loras: [
          { path: "detail.tuner", strength: 0.75, },
          { slug: "style.sdxl", strength: 0.4, },
        ],
      },
    },);

    expect(JSON.parse(form.get("loras",) as string,),).toEqual([
      { slug: "detail.tuner", strength: 0.75, },
      { slug: "style.sdxl", strength: 0.4, },
    ],);
  });

  it("omits the mask part and empty scalars when not requested", () => {
    const form = buildHonkboxEditForm({ image: png("source",), params: { prompt: "", seed: 0, }, },);
    expect(form.has("mask",),).toBe(false,);
    expect(form.get("prompt",),).toBe("",);
    expect(form.get("seed",),).toBe("0",);
    expect(form.has("cfg_scale",),).toBe(false,);
    expect(form.has("loras",),).toBe(false,);
  });
});

describe("HonkboxEditProvider", () => {
  it("reports only the shipped imageOps gate as healthy", async () => {
    const caps = {
      api_version: "v1",
      server: { name: "honkbox", version: "0.9.0", },
      features: {
        vision: { built: false, models: 0, },
        controlnet: { available: false, models: 0, },
        lora: true,
        video: false,
        jobs: false,
        events: false,
        vad: false,
        experimentalAshSd: false,
        blender: false,
        artifactDelivery: false,
      },
      formats: {
        read: ["png",],
        write: [],
        limits: { outputCompression: { min: 0, max: 100, appliesTo: "jpeg", }, bodyBytes: 1, },
      },
      auth: { mode: "bearer", },
      queue: { gpuSlots: 1, queueWaitSecs: 1, retryAfterSecs: 1, kinds: [], },
      storage: { dataDirPresent: true, },
      openapi: "/v1/openapi.json",
      models: "/v1/models",
    };

    const withOps = parseHonkboxCapabilities({ ...caps, image_ops: { ops: ["edits",], }, },);
    const withoutOps = parseHonkboxCapabilities(caps,);
    if (!withOps.ok || !withoutOps.ok) { throw new Error("test capability fixture rejected",); }

    const probe = (
      parsed: typeof withOps,
    ) => ({ ok: true, capabilities: parsed.capabilities, supported: true, latencyMs: 0, } as const);

    expect(
      await new HonkboxEditProvider({ baseUrl: "http://127.0.0.1:9010/v1", probe: probe(withOps,), },).healthCheck(),
    ).toBe(true,);

    expect(
      await new HonkboxEditProvider({ baseUrl: "http://127.0.0.1:9010/v1", probe: probe(withoutOps,), },).healthCheck(),
    ).toBe(false,);

    expect(await new HonkboxEditProvider({ baseUrl: "http://127.0.0.1:9010/v1", probe: undefined, },).healthCheck(),)
      .toBe(false,);
  });
});

const SOURCE_PNG = makeMinimalPng(4, 4,);
const OUTPUT_PNG = makeMinimalPng(8, 8,);

const EDIT_TEMPLATE: WorkflowTemplate = {
  id: "honkbox-exec-probe",
  name: "Honkbox Upscale",
  description: "stub",
  category: "img2img",
  backends: ["honkbox",],
  required_nodes: [],
  parameters: [
    { name: "image", type: "image", label: "Source", default: "", },
    { name: "mask", type: "image", label: "Mask", default: "", },
  ],
  build: () => ({}),
};

const EDIT_REQUEST: ImageEditRequest = {
  template_id: EDIT_TEMPLATE.id,
  backend: "honkbox",
  params: {},
  chatId: "chat-hb",
  messageId: "msg-hb",
};

const describeReal = describePristine(createAsset, "createAsset",);

describeReal("HonkboxEditProvider execution", () => {
  async function harness() {
    // In-repo gitignored scratch dir; no global config/DB stubs.
    const uploadDir = mkdtempSync(join(process.cwd(), ".tmp", "honkbox-edit-",),);
    const { db, sqlite, } = await createTestDb();
    try {
      const ownerId = await insertUsers(db, "hb-owner", "HB Owner",);
      const { asset: source, } = await createAsset({
        database: db,
        uploadDir,
        input: {
          ownerId,
          filename: "source.png",
          mimeType: "image/png",
          assetType: AssetType.Image,
          sizeBytes: SOURCE_PNG.byteLength,
          buffer: SOURCE_PNG,
          dedupe: false,
        },
      },);

      return {
        db,
        uploadDir,
        ownerId,
        sourceId: source.id,
        close: () => {
          sqlite.close();
          rmSync(uploadDir, { recursive: true, force: true, },);
        },
      };
    } catch (error) {
      sqlite.close();
      rmSync(uploadDir, { recursive: true, force: true, },);
      throw error;
    }
  }

  it("persists edits with links and dedupe disabled", async () => {
    const h = await harness();
    try {
      const b64 = OUTPUT_PNG.toString("base64",);
      let posts = 0;
      const progress: string[] = [];
      const provider = new HonkboxEditProvider({
        baseUrl: "http://127.0.0.1:9010/v1",
        probe: undefined,
        database: h.db,
        uploadDir: h.uploadDir,
        post: async (url, form, apiKey,) => {
          posts++;
          expect(url,).toBe("http://127.0.0.1:9010/v1/images/edits",);
          expect(apiKey,).toBeUndefined();
          expect((form.get("image",) as File).type,).toBe("image/png",);
          expect((form.get("mask",) as File).type,).toBe("image/png",);
          return { data: [{ b64_json: b64, }, { b64_json: b64, },], };
        },
      },);

      const results = await provider.execute(
        { ...EDIT_REQUEST, params: { image: h.sourceId, mask: h.sourceId, }, },
        EDIT_TEMPLATE,
        { ownerId: h.ownerId, onProgress: (p,) => progress.push(p.status,), },
      );

      expect(posts,).toBe(1,);
      expect(progress,).toEqual(["pending", "running", "completed",],);
      expect(results,).toHaveLength(2,);
      expect(results[0]!.id,).not.toBe(results[1]!.id,);
      expect(Object.keys(results[0]!,).sort(),).toEqual(["filename", "id", "mimeType", "url",],);
      expect(results[0]!.filename,).toMatch(/^honkbox-edit-.+-0\.png$/,);
      expect(results[1]!.filename,).toMatch(/^honkbox-edit-.+-1\.png$/,);
      expect(results[0]!.mimeType,).toBe("image/png",);
      expect(results[0]!.url,).toBe(`/api/v1/assets/${results[0]!.id}/raw`,);

      const rows = await h.db
        .selectFrom("assets",)
        .select(["id", "owner_id", "alt_text", "mime_type", "content_hash",],)
        .where("id", "in", [results[0]!.id, results[1]!.id,],)
        .execute();

      expect(rows,).toHaveLength(2,);
      for (const row of rows) {
        expect(row.owner_id,).toBe(h.ownerId,);
        expect(row.alt_text,).toBe("Honkbox Honkbox Upscale",);
        expect(row.mime_type,).toBe("image/png",);
        expect(row.content_hash,).toBeNull();
      }

      const links = await h.db
        .selectFrom("asset_links",)
        .select(["entity_type", "entity_id", "label",],)
        .where("asset_id", "=", results[0]!.id,)
        .orderBy("sort_order",)
        .execute();

      expect(links,).toEqual([
        { entity_type: AssetLinkEntity.Chat, entity_id: "chat-hb", label: "Honkbox Upscale", },
        { entity_type: AssetLinkEntity.Message, entity_id: "msg-hb", label: "Honkbox Upscale", },
      ],);
    } finally {
      h.close();
    }
  });

  it("normalizes a JPEG source and keeps JPEG mimeType independent of .jpg filename", async () => {
    const h = await harness();
    try {
      const jpegSource = await sharp({
        create: { width: 8, height: 8, channels: 3, background: { r: 10, g: 20, b: 30, }, },
      },).jpeg().toBuffer();

      const { asset: jpegAsset, } = await createAsset({
        database: h.db,
        uploadDir: h.uploadDir,
        input: {
          ownerId: h.ownerId,
          filename: "source.jpg",
          mimeType: "image/jpeg",
          assetType: AssetType.Image,
          sizeBytes: jpegSource.byteLength,
          buffer: jpegSource,
          dedupe: false,
        },
      },);

      const jpegOutput = await sharp({
        create: { width: 16, height: 16, channels: 3, background: { r: 200, g: 100, b: 50, }, },
      },).jpeg().toBuffer();

      let postedImage: File | undefined;
      const provider = new HonkboxEditProvider({
        baseUrl: "http://127.0.0.1:9010/v1",
        probe: undefined,
        database: h.db,
        uploadDir: h.uploadDir,
        post: async (_url, form,) => {
          postedImage = form.get("image",) as File;
          return { data: [{ b64_json: jpegOutput.toString("base64",), },], };
        },
      },);

      const [result,] = await provider.execute(
        { ...EDIT_REQUEST, params: { image: jpegAsset.id, }, },
        EDIT_TEMPLATE,
        { ownerId: h.ownerId, },
      );

      expect(postedImage?.type,).toBe("image/png",);
      expect(new Uint8Array(await postedImage!.arrayBuffer(),).subarray(0, 8,),)
        .toEqual(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10,],),);

      expect(result!.filename,).toMatch(/^honkbox-edit-.+-0\.jpg$/,);
      expect(result!.mimeType,).toBe("image/jpeg",);

      const row = await h.db
        .selectFrom("assets",)
        .select(["filename", "mime_type",],)
        .where("id", "=", result!.id,)
        .executeTakeFirstOrThrow();

      expect(row.filename,).toBe(result!.filename,);
      expect(row.mime_type,).toBe("image/jpeg",);
    } finally {
      h.close();
    }
  });

  it("rejects a request without an input image parameter before posting", async () => {
    const h = await harness();
    try {
      let posts = 0;
      const provider = new HonkboxEditProvider({
        baseUrl: "http://127.0.0.1:9010/v1",
        probe: undefined,
        database: h.db,
        uploadDir: h.uploadDir,
        post: async () => {
          posts++;
          return { data: [], };
        },
      },);

      await expect(provider.execute(EDIT_REQUEST, EDIT_TEMPLATE, { ownerId: h.ownerId, },),)
        .rejects.toThrow("honkbox image edit requires an input image parameter",);

      expect(posts,).toBe(0,);
      expect(await h.db.selectFrom("assets",).select("id",).execute(),).toHaveLength(1,);
    } finally {
      h.close();
    }
  });

  it("rejects an unowned input asset before posting", async () => {
    const h = await harness();
    try {
      let posts = 0;
      const provider = new HonkboxEditProvider({
        baseUrl: "http://127.0.0.1:9010/v1",
        probe: undefined,
        database: h.db,
        uploadDir: h.uploadDir,
        post: async () => {
          posts++;
          return { data: [], };
        },
      },);

      await expect(
        provider.execute({ ...EDIT_REQUEST, params: { image: "missing-asset", }, }, EDIT_TEMPLATE, {
          ownerId: h.ownerId,
        },),
      ).rejects.toThrow(/asset not found or not owned by the caller/,);

      expect(posts,).toBe(0,);
      expect(await h.db.selectFrom("assets",).select("id",).execute(),).toHaveLength(1,);
    } finally {
      h.close();
    }
  });

  it("rejects an empty edits response before persisting an asset", async () => {
    const h = await harness();
    try {
      let posts = 0;
      const provider = new HonkboxEditProvider({
        baseUrl: "http://127.0.0.1:9010/v1",
        probe: undefined,
        database: h.db,
        uploadDir: h.uploadDir,
        post: async () => {
          posts++;
          return { data: [{ b64_json: "", }, {},], };
        },
      },);

      await expect(
        provider.execute({ ...EDIT_REQUEST, params: { image: h.sourceId, }, }, EDIT_TEMPLATE, { ownerId: h.ownerId, },),
      ).rejects.toThrow("honkbox image edit returned no images",);

      expect(posts,).toBe(1,);
      expect(await h.db.selectFrom("assets",).select("id",).execute(),).toHaveLength(1,);
    } finally {
      h.close();
    }
  });
},);
