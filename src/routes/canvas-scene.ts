// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * CanvasScene read model — mounted ONLY from the v1 barrel
 * (`src/routes/v1/standalone-surface.ts`), which passes `/api/v1`.
 *
 *   GET /api/v1/chats/:id/canvas-scene
 *
 * A read-only projection joining the latest game state, the chat grid ->
 * map binding, the bound world map (signed tile URL, never bytes), the map
 * zones and the empty P0 objects layer. Both the chat and the bound map's
 * world must be accessible; either failure is a 404 so ids never leak.
 */

import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { isEncryptedAsset, } from "../assets/encryption";
import { getAsset, getAssetShares, } from "../assets/service";
import { assetSigningEpoch, resolveSignedUrlSecret, signAssetUrl, } from "../assets/signed-url";
import { checkChatAccess, } from "../chat/service";
import type { Config, } from "../config/schema";
import type { DB, } from "../db/schema";
import { getLatestGameState, } from "../game-state";
import { resolveChatGridBinding, } from "../game-state/grid-binding";
import { notFound, } from "../validation/middleware";
import { CanvasSceneSchema, ErrorResponse, } from "../validation/schemas";
import { listZones, } from "../worlds/maps";
import { jsonResponse, requireUserId, } from "./http-utils";
import type { ConfigHandlerOpts as HandleOpts, } from "./http-utils/handler-context";
import { requireWorldAccess, } from "./worlds/access";

interface RouteCtx {
  params: { id: string };
  userRole?: string | null;
}

/**
 * Mint a signed raw-asset URL for a map tile, or null when the asset is
 * missing, encrypted (signed URLs cannot serve encrypted bytes), or signing
 * is unconfigured.
 * @param database - Kysely handle
 * @param config - server config carrying the signing secret
 * @param assetId - tile asset id
 * @returns a relative signed URL, or null when no URL can be minted
 * @throws {unknown} rethrows signing failures
 */
async function mintTileUrl(
  database: Kysely<DB>,
  config: Config,
  assetId: string,
): Promise<string | null> {
  const asset = await getAsset(database, assetId,);
  if (!asset || isEncryptedAsset(asset,)) { return null; }

  const secret = resolveSignedUrlSecret(config.assets.signedUrlSecret, config.auth.jwtSecret,);
  if (!secret) { return null; }

  const shares = await getAssetShares(database, assetId,);
  const epoch = assetSigningEpoch(asset, shares.map((share,) => share.id),);
  const signed = await signAssetUrl({
    secret,
    assetId,
    ownerId: asset.owner_id,
    action: "raw",
    expiresInSeconds: config.assets.signedUrlExpirySeconds ?? 900,
    epoch,
  },);

  return `/api/v1/assets/${encodeURIComponent(assetId,)}/raw?expires=${signed.expiresAt}&sig=${signed.token}`;
}

/**
 * Build the Elysia canvas-scene routes.
 * @param opts - database + config for the projection and tile signing
 * @param prefix - route prefix (default `/api/v1`)
 * @returns Elysia instance with the canvas-scene GET route
 */
export function canvasSceneRoutes(opts: HandleOpts, prefix = "/api/v1",): Elysia {
  const { database, config, } = opts;

  return new Elysia({ name: "canvas-scene", },)
    .get(
      `${prefix}/chats/:id/canvas-scene`,
      async (ctx: RouteCtx,) => {
        const userId = requireUserId(ctx,);
        if (typeof userId !== "string") { return userId; }

        const chatId = ctx.params.id;
        const userRole = ctx.userRole ?? null;
        const access = await checkChatAccess(database, chatId, userId, userRole,);
        if (!access.ok) { return notFound("Chat not found",); }

        const chat = await database
          .selectFrom("chats",)
          .select(["current_location_id", "world_id",],)
          .where("id", "=", chatId,)
          .executeTakeFirst();

        if (!chat) { return notFound("Chat not found",); }

        const locationId = chat.current_location_id ?? null;
        const latest = await getLatestGameState({ database, chatId, locationId, },);
        const binding = chat.world_id
          ? await resolveChatGridBinding(database, { worldId: chat.world_id, locationId, },)
          : null;

        let map: {
          id: string;
          name: string;
          width: number;
          height: number;
          tileAssetId: string | null;
          tileUrl: string | null;
        } | null = null;

        let zones = [] as Awaited<ReturnType<typeof listZones>>;

        if (binding && chat.world_id) {
          const denied = await requireWorldAccess(database, chat.world_id, userId, userRole,);
          if (denied) { return denied; }

          const mapRow = await database
            .selectFrom("world_maps",)
            .select(["id", "name", "width", "height", "tile_asset_id",],)
            .where("id", "=", binding.mapId,)
            .where("world_id", "=", chat.world_id,)
            .executeTakeFirst();

          if (!mapRow) { return notFound("Map not found",); }

          const tileUrl = mapRow.tile_asset_id
            ? await mintTileUrl(database, config, mapRow.tile_asset_id,)
            : null;

          map = {
            id: mapRow.id,
            name: mapRow.name,
            width: mapRow.width,
            height: mapRow.height,
            tileAssetId: mapRow.tile_asset_id,
            tileUrl,
          };

          zones = await listZones(database, { mapId: mapRow.id, },);
        }

        return jsonResponse({
          schemaVersion: 1,
          chatId,
          binding,
          map,
          zones,
          state: latest?.state ?? null,
          analysis: latest?.analysis ?? null,
          objects: [],
        },);
      },
      {
        params: t.Object({ id: t.String(), },),
        response: {
          200: CanvasSceneSchema,
          401: ErrorResponse,
          404: ErrorResponse,
          422: ErrorResponse,
        },
        detail: {
          summary: "Get chat canvas scene",
          description:
            "Read-only CanvasScene view-model for the chat: grid binding, bound world map with a signed tile URL, map zones, latest game state and diff analysis. 404 when the chat or the bound map's world is not accessible.",
          tags: ["Game State",],
        },
      },
    );
}
