// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 256
/**
 * Music Link Service — URL validation, oEmbed fetching, and DB storage
 * for music link messages (Spotify, YouTube Music, SoundCloud, Apple Music,
 * Bandcamp).
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { escapeHtml, } from "../routes/views/escape-html";
import { can, } from "../users/permissions";
import { safeFetch, uid, } from "../utils";
import type { MusicService, } from "../validation/schemas/music-links";
import { isChatOwner, } from "./service/owners-core";

// ── Types ────────────────────────────────────────────────────
// Types split into ./music-links/types.ts
import type { MusicLinkConfig, MusicLinkRow, MusicMetadata, StoreParams, } from "./music-links/types";
import { extractTrackId, SERVICES, toEmbedSrc, toServiceUrl, } from "./music-links/url";

// ── Factory ──────────────────────────────────────────────────

/**
 * @param db
 * @param config
 * @returns Kysely<T>
 */
export function createMusicLinkService(db: Kysely<DB>, config: MusicLinkConfig,) {
  /**
   * Detect which music service (if any) a URL belongs to.
   * @param url
   * @returns void
   */
  function validateUrl(url: string,): MusicService | null {
    for (
      const [service, { pattern, },] of Object.entries(SERVICES,) as [
        MusicService,
        { pattern: RegExp; oembed: string | null },
      ][]
    ) {
      if (pattern.test(url,)) {
        return service;
      }
    }

    return null;
  }

  /**
   * Fetch oEmbed metadata from a supporting service (Spotify, SoundCloud).
   * Returns raw oEmbed JSON fields; caller extracts what it needs.
   * @param url
   * @param oembedEndpoint
   * @returns void
   */
  async function fetchOembed(url: string, oembedEndpoint: string,): Promise<Record<string, unknown> | null> {
    try {
      const fetchUrl = `${oembedEndpoint}?url=${encodeURIComponent(url,)}&format=json`;
      // safeFetch: 5s timeout, non-2xx -> ok:false, JSON parsed with the same
      // safeJsonParse the old safeResponseJson path used. `redirect: "follow"`
      // keeps the bare-fetch default (oEmbed endpoints redirect).
      const result = await safeFetch<unknown>(fetchUrl, { timeout: 5000, redirect: "follow", },);
      if (!result.ok) { return null; }
      const data: unknown = result.data;
      if (typeof data !== "object" || data === null || Array.isArray(data,)) { return null; }
      return data as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  /**
   * Fetch metadata for a URL — uses oEmbed where available, otherwise
   * constructs embed HTML directly from the URL.
   * @param url
   * @param service
   * @returns void
   */
  async function fetchMetadata(url: string, service: MusicService,): Promise<MusicMetadata> {
    const { oembed, } = SERVICES[service];

    // Spotify / SoundCloud — use oEmbed
    if (oembed) {
      const data = await fetchOembed(url, oembed,);
      if (data) {
        return {
          title: String(data["title"] ?? "Unknown",),
          artist: String(data["author_name"] ?? "Unknown",),
          thumbnailUrl: data["thumbnail_url"] ? String(data["thumbnail_url"],) : null,
          durationSecs: null,
          serviceTrackId: extractTrackId(url, service,),
          serviceUrl: toServiceUrl(url, service,),
          isPlaylist: url.includes("/playlist/",) || url.includes("/album/",),
          trackCount: null,
          explicit: false,
          year: null,
          genre: null,
        };
      }
    }

    // YouTube Music / Apple Music / Bandcamp — iframe embed from URL
    return {
      title: "Music",
      artist: "Unknown",
      thumbnailUrl: null,
      durationSecs: null,
      serviceTrackId: extractTrackId(url, service,),
      serviceUrl: toServiceUrl(url, service,),
      isPlaylist: false,
      trackCount: null,
      explicit: false,
      year: null,
      genre: null,
    };
  }

  /**
   * Get iframe embed HTML for a URL — uses oEmbed HTML where available,
   * otherwise constructs an iframe src from the URL.
   * @param url
   * @param service
   * @returns void
   */
  async function getEmbedHtml(url: string, service: MusicService,): Promise<string> {
    const { oembed, } = SERVICES[service];

    if (oembed) {
      const data = await fetchOembed(url, oembed,);
      if (data && typeof data["html"] === "string") {
        return data["html"] as string;
      }
    }

    // Fallback: construct iframe directly
    const embedSrc = escapeHtml(toEmbedSrc(url, service,),);
    return `<iframe src="${embedSrc}" width="400" height="80" allow="autoplay" ` +
      `frameborder="0" scrolling="no"></iframe>`;
  }

  /**
   * Persist a music link to the DB.
   * @param params
   */
  async function store(params: StoreParams,): Promise<MusicLinkRow> {
    const id = uid();
    const { nsfwFilterEnabled, } = config;

    const nsfwHidden = params.metadata.explicit && nsfwFilterEnabled ? 1 : 0;

    await db
      .insertInto("music_links",)
      .values({
        id,
        chat_id: params.chatId,
        section_id: params.sectionId ?? null,
        sender_id: params.senderId,
        service: params.service,
        url: params.url,
        embed_html: nsfwHidden ? null : params.embedHtml,
        title: params.metadata.title,
        artist: params.metadata.artist,
        thumbnail_url: params.metadata.thumbnailUrl,
        duration_secs: params.metadata.durationSecs,
        service_track_id: params.metadata.serviceTrackId,
        service_url: params.metadata.serviceUrl,
        is_playlist: params.metadata.isPlaylist ? 1 : 0,
        track_count: params.metadata.trackCount,
        explicit: params.metadata.explicit ? 1 : 0,
        year: params.metadata.year,
        genre: params.metadata.genre,
        nsfw_hidden: nsfwHidden,
        created_at: new Date().toISOString(),
      },)
      .execute();

    const row = await db
      .selectFrom("music_links",)
      .selectAll()
      .where("id", "=", id,)
      .executeTakeFirst();

    return row as MusicLinkRow;
  }

  /**
   * List all music links in a chat, chronological.
   *
   * Caller is responsible for chat access enforcement — this function
   * returns whatever rows belong to `chatId`.
   * @param chatId
   * @returns void
   */
  async function list(chatId: string,): Promise<MusicLinkRow[]> {
    const rows = await db
      .selectFrom("music_links",)
      .selectAll()
      .where("chat_id", "=", chatId,)
      .orderBy("created_at", "asc",)
      .execute();

    return rows as MusicLinkRow[];
  }

  /**
   * Delete a music link. Enforces ownership:
   *   - admin role bypasses owner check
   *   - any chat owner (chat_owners set) can delete any link in their chat
   *   - original sender can delete their own link
   *
   * Returns true if a row was deleted, false if the link was missing or
   * the caller lacked permission (caller should map false → 404).
   * @param id
   * @param userId
   * @param userRole
   * @returns void
   */
  async function destroy(id: string, userId: string, userRole: string | null | undefined,): Promise<boolean> {
    const row = await db
      .selectFrom("music_links",)
      .innerJoin("chats", "chats.id", "music_links.chat_id",)
      .select(["music_links.sender_id", "music_links.chat_id",],)
      .where("music_links.id", "=", id,)
      .executeTakeFirst();

    if (!row) { return false; }

    const isAdmin = can(userRole, "admin.chat",);
    const chatOwner = await isChatOwner(db, row.chat_id, userId,);
    const isOriginalSender = row.sender_id === userId;
    if (!isAdmin && !chatOwner && !isOriginalSender) { return false; }

    await db.deleteFrom("music_links",).where("id", "=", id,).execute();
    return true;
  }

  return { validateUrl, fetchMetadata, getEmbedHtml, store, list, destroy, };
}

/** */
export type MusicLinkService = ReturnType<typeof createMusicLinkService>;
