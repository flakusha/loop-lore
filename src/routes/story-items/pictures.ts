// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { persistGeneratedImages, } from "../../assets/service";
import { loadConfig, } from "../../config/load";
import { AssetLinkEntity, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { buildAssetPipeline, } from "../../generation/asset-pipeline";
import { generateImagesWithFailover, type ImageGenOutcome, } from "../../generation/image-engine";
import {
  probeImageProviders,
  runHonkboxImage,
  type HonkboxImageRun,
  type HonkboxImageRunOptions,
  type ImageProviderProbe,
} from "../../generation/image-gen-route";
import { userApiKeyResolver, } from "../../generation/providers/user-api-key";
import { ErrorResponse, Id, } from "../../validation/schemas";
import { HttpStatus, jsonCreated, jsonError, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import { checkWorldOwnership, } from "./handlers";

/** Payload of a successful owner-triggered item picture request. */
export interface ItemPictureResponse {
  ok: true;
  assetId: string;
  imageUrl: string;
  replaced: boolean;
}

/** Optional seams for tests and alternate upload roots. `probe` and
 * `dispatchHonkbox` stand in for the shared provider probe / honkbox
 * dispatch (the real ones need configured providers). */
export interface ItemPictureOpts {
  /** Archive the existing live link and regenerate. */
  force?: boolean;
  /** Asset upload root (defaults to config). */
  uploadDir?: string;
  /** Generation seam (tests); defaults to the real failover engine. */
  generate?: (prompt: string,) => Promise<ImageGenOutcome>;
  /** Provider-probe seam (tests); defaults to the shared probe. */
  probe?: ImageProviderProbe;
  /** Honkbox dispatch seam (tests); defaults to the shared runner. */
  dispatchHonkbox?: (opts: HonkboxImageRunOptions,) => Promise<HonkboxImageRun>;
}


/**
 * Owner-triggered item picture (Lane V, wave 1226c).
 *
 * AuthZ mirrors the other story-items handlers: non-owners and missing
 * worlds both surface as 404, so existence is not leaked.
 *
 * Approval model: `worlds.item_generation_approval` (migration 073) is the
 * per-world mode for LLM-CREATED DEFINITIONS. The OWNER trigger here IS the
 * approval — owner-requested content is owner-authored, so the picture is
 * generated immediately; the resulting asset remains reviewable through the
 * platform's existing asset moderation surface. No second approval table and
 * no `asset_reviews` consultation.
 *
 * Repeat-request rule: REPLACE. While a live (`archived_at IS NULL`) item
 * link exists, a second request is refused (409) unless `force`; a forced
 * request archives the prior live link(s) before generating, so at most one
 * live link per definition ever exists.
 * @param database
 * @param worldId
 * @param itemId
 * @param userId
 * @param userRole
 * @param opts
 * @returns 201 `{ ok, assetId, imageUrl, replaced }`, or an error response
 */
export async function handleItemPicture(
  database: Kysely<DB>,
  worldId: string,
  itemId: string,
  userId: string | null,
  userRole: string | null,
  opts: ItemPictureOpts = {},
) {
  if (!(await checkWorldOwnership(database, worldId, userId, userRole,))) {
    return jsonError({ message: "World not found", status: HttpStatus.NotFound, },);
  }

  const definition = await database
    .selectFrom("items",)
    .select(["id", "name", "description",],)
    .where("id", "=", itemId,)
    .where("world_id", "=", worldId,)
    .executeTakeFirst();

  if (!definition) {
    return jsonError({ message: "Item not found", status: HttpStatus.NotFound, },);
  }

  const existingLive = await database
    .selectFrom("asset_links",)
    .select(["asset_id",],)
    .where("entity_type", "=", AssetLinkEntity.Item,)
    .where("entity_id", "=", itemId,)
    .where("archived_at", "is", null,)
    .execute();

  let replaced = false;
  if (existingLive.length > 0) {
    if (!opts.force) {
      return jsonError({
        message: "This item already has a picture. Retry with force=1 to replace it.",
        status: HttpStatus.Conflict,
      },);
    }

    await database
      .updateTable("asset_links",)
      .set({ archived_at: new Date().toISOString(), },)
      .where("entity_type", "=", AssetLinkEntity.Item,)
      .where("entity_id", "=", itemId,)
      .where("archived_at", "is", null,)
      .execute();

    replaced = true;
  }

  const { imagePrompt, } = buildAssetPipeline().run({
    kind: "item",
    name: definition.name,
    description: definition.description ?? "",
  },);

  const config = loadConfig();
  const links = [{
    entityType: AssetLinkEntity.Item,
    entityId: itemId,
    label: "picture",
  }];

  let outcome: ImageGenOutcome;
  if (opts.generate) {
    outcome = await opts.generate(imagePrompt,);
  } else {
    // Same provider probe as the image generation route: a honkbox-only
    // deployment (no local sd provider) must dispatch through the SAME
    // honkbox path that route uses, not fail with a provider-configured error.
    const probe = opts.probe ?? await probeImageProviders(database, config,);

    if (probe.sd.length === 0 && !probe.honkbox) {
      return jsonError({
        message:
          "No image generation provider configured. Set config.generation.providers.sd or the honkbox provider in your config file.",
        status: HttpStatus.BadGateway,
      },);
    }

    if (probe.honkbox && probe.sd.length === 0) {
      // Honkbox owns GPU admission; the landed ingest persists the asset rows
      // and links, so no second persist happens here.
      const dispatch = opts.dispatchHonkbox ?? runHonkboxImage;
      const run = await dispatch({
        honkbox: probe.honkbox,
        database,
        uploadDir: opts.uploadDir ?? config.assets.uploadDir,
        userId: userId!,
        prompt: imagePrompt,
        outputFormat: "png",
        n: 1,
        links,
      },);

      if (!run.ok) {
        return jsonError({ message: run.detail, status: run.status, },);
      }

      const asset = run.artifacts[0]!.asset;
      return jsonCreated(
        {
          ok: true,
          assetId: asset.id,
          imageUrl: `/api/v1/assets/${asset.id}/raw`,
          replaced,
        } satisfies ItemPictureResponse,
      );
    }

    const resolveKey = userApiKeyResolver({ userId: userId ?? undefined, config, db: database, },);
    outcome = await generateImagesWithFailover(
      probe.sd,
      "generate",
      { prompt: imagePrompt, n: 1, outputFormat: "png", },
      resolveKey,
    );
  }

  if (!outcome.ok) {
    return jsonError({ message: outcome.error, status: HttpStatus.BadGateway, },);
  }

  const persisted = await persistGeneratedImages({
    database,
    uploadDir: opts.uploadDir ?? config.assets.uploadDir,
    images: outcome.images,
    mimeType: outcome.mimeType,
    ownerId: userId!,
    altText: `${definition.name} item picture`,
    links,
  },);

  const asset = persisted[0]!.asset;
  return jsonCreated(
    {
      ok: true,
      assetId: asset.id,
      imageUrl: `/api/v1/assets/${asset.id}/raw`,
      replaced,
    } satisfies ItemPictureResponse,
  );
}

/**
 * @param root0
 * @param root0.database
 * @param prefix
 * @returns {Elysia}
 */
export function storyItemPictureRoutes({ database, }: { database: Kysely<DB> }, prefix = "/api",) {
  return new Elysia({ name: "story-items-pictures", },)
    .post(`${prefix}/worlds/:worldId/items/:itemId/picture`, async (ctx,) => {
      const { userId, userRole, } = requestAuth(ctx,);
      const { worldId, itemId, } = ctx.params;
      return handleItemPicture(database, worldId, itemId, userId, userRole, {
        force: ctx.query.force === "1",
      },);
    }, {
      params: t.Object({ worldId: Id, itemId: Id, },),
      query: t.Optional(t.Object({ force: t.Optional(t.String(),), },),),
      response: {
        201: t.Object({
          ok: t.Boolean(),
          assetId: Id,
          imageUrl: t.String(),
          replaced: t.Boolean(),
        },),
        401: ErrorResponse,
        404: ErrorResponse,
        409: ErrorResponse,
        502: ErrorResponse,
      },
      detail: {
        summary: "Generate item picture",
        description:
          "Owner-triggered concept-art picture for an item definition. Synchronous; the image links via asset_links(entity_type=item). Refuses while a live picture exists unless force=1 (replace semantics).",
        tags: ["Story Items",],
      },
    },);
}
