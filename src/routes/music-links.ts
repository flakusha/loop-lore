// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Music Links — Elysia route plugin.
 */
import { Elysia, t, } from "elysia";
import type { Kysely, } from "kysely";
import { createMusicLinkService, } from "../chat/music-links";
import { checkChatAccess, } from "../chat/service";
import type { DB, } from "../db/schema";
import { ErrorResponse, } from "../validation/schemas";
import {
  ChatIdParams,
  MusicLinkCreateBody,
  MusicLinkIdParams,
  MusicLinkResponse,
} from "../validation/schemas/music-links";
import {
  jsonCreated,
  jsonNoContent,
  jsonResponse,
  notFoundResponse,
  requireUserId,
} from "./http-utils";
import { requestAuth, } from "./http-utils/handler-context";

/** */
export interface MusicLinkHandlerOpts {
  database: Kysely<DB>;
  nsfwFilterEnabled?: boolean;
}

/**
 * @param opts
 * @param prefix
 * @returns {Elysia<"", { decorator: {}; store: {}; derive: {}; resolve: {}; }, { typebox: {}; error: {}; }, { schema: {}; standaloneSchema: {}; macro: {}; macroFn: {}; parser: {}; response: {}; }, { [x: string]: { chats: { ":id": { "music-links": { ...; }; }; }; }; } & { ...; } & { ...; }, { ...; }, { ...; }>}
 */
export function musicLinksRoutes(opts: MusicLinkHandlerOpts, prefix = "/api",) {
  const { database: db, nsfwFilterEnabled = false, } = opts;

  const service = createMusicLinkService(db as Kysely<DB>, {
    nsfwFilterEnabled,
  },);

  return (
    new Elysia({ name: "music-links", },)
      .post(
        `${prefix}/chats/:id/music-links`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          const chatId = ctx.params.id as string;
// hint: Logic changed on both sides. Requires understanding intent of each change.
          const userRole = requestAuth(ctx,).userRole;
          const access = await checkChatAccess(db, chatId, userId, userRole,);
          if (!access.ok) { return notFoundResponse("Chat not found",); }

          const body = ctx.body as { url: string; sectionId?: string | null };
          // Detect service
          const serviceName = service.validateUrl(body.url,);
          if (!serviceName) {
            return jsonResponse({ error: "Unsupported music service URL", }, 400,);
          }

          // Fetch metadata + embed (post-auth: prevents unauth-cost SSRF probes)
          const metadata = await service.fetchMetadata(body.url, serviceName,);
          const embedHtml = await service.getEmbedHtml(body.url, serviceName,);

          // Persist
          const row = await service.store({
            chatId,
            senderId: userId,
            sectionId: body.sectionId ?? null,
            url: body.url,
            service: serviceName,
            metadata,
            embedHtml,
          },);

          return jsonCreated(toResponse(row,),);
        },
        {
          body: MusicLinkCreateBody,
          params: ChatIdParams,
          response: {
            201: MusicLinkResponse,
            400: t.Object({ error: t.String(), },),
            401: t.Void(),
            404: t.Object({ error: t.String(), },),
            422: ErrorResponse,
          },
          detail: {
            summary: "Share a music link",
            description: "Validate a music URL, fetch oEmbed metadata, and store the link.",
            tags: ["Chats", "Music Links",],
          },
        },
      )
      .get(
        `${prefix}/chats/:id/music-links`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          const chatId = ctx.params.id as string;
          const userRole = requestAuth(ctx,).userRole;
          const access = await checkChatAccess(db, chatId, userId, userRole,);
          if (!access.ok) { return notFoundResponse("Chat not found",); }

          const rows = await service.list(chatId,);

          return jsonResponse({ data: rows.map(toResponse,), },);
        },
        {
          params: ChatIdParams,
          response: {
            200: t.Object({ data: t.Array(MusicLinkResponse,), },),
            401: t.Void(),
            404: t.Object({ error: t.String(), },),
            422: ErrorResponse,
          },
          detail: {
            summary: "List music links in a chat",
            tags: ["Chats", "Music Links",],
          },
        },
      )
      .delete(
        `${prefix}/music-links/:id`,
        async (ctx,) => {
          const userId = requireUserId(ctx,);
          if (typeof userId !== "string") { return userId; }

          const id = ctx.params.id as string;
          const userRole = requestAuth(ctx,).userRole;
          const deleted = await service.destroy(id, userId, userRole,);
          if (!deleted) { return notFoundResponse("Music link not found",); }

          return jsonNoContent();
        },
        {
          params: MusicLinkIdParams,
          response: {
            204: t.Void(),
            401: t.Void(),
            404: t.Object({ error: t.String(), },),
            422: ErrorResponse,
          },
          detail: {
            summary: "Delete a music link",
            tags: ["Music Links",],
          },
        },
      )
  );
}

// ── Response mapper ──────────────────────────────────────────

/**
 * @param row
 * @param row.id
 * @param row.chat_id
 * @param row.service
 * @param row.url
 * @param row.embed_html
 * @param row.title
 * @param row.artist
 * @param row.thumbnail_url
 * @param row.duration_secs
 * @param row.service_track_id
 * @param row.service_url
 * @param row.is_playlist
 * @param row.track_count
 * @param row.explicit
 * @param row.nsfw_hidden
 * @param row.created_at
 */
function toResponse(row: {
  id: string;
  chat_id: string;
  service: string;
  url: string;
  embed_html: string | null;
  title: string;
  artist: string;
  thumbnail_url: string | null;
  duration_secs: number | null;
  service_track_id: string;
  service_url: string;
  is_playlist: number;
  track_count: number | null;
  explicit: number;
  nsfw_hidden: number;
  created_at: string;
},) {
  return {
    id: row.id,
    chatId: row.chat_id,
    service: row.service,
    url: row.url,
    embedHtml: row.embed_html,
    title: row.title,
    artist: row.artist,
    thumbnailUrl: row.thumbnail_url,
    durationSecs: row.duration_secs,
    serviceTrackId: row.service_track_id,
    serviceUrl: row.service_url,
    isPlaylist: row.is_playlist === 1,
    trackCount: row.track_count,
    explicit: row.explicit === 1,
    nsfwHidden: row.nsfw_hidden === 1,
    createdAt: row.created_at,
  };
}
