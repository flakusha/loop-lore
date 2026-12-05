// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { MusicService, } from "../validation/schemas/music-links";
import { createMusicLinkService, } from "./music-links";

// Mock DB — typed as `unknown`; the service is invoked via `as never` so only
// the methods we actually call need to exist on the object.
// Captures the most recent `insertInto(table).values(row)` call and echoes it
// back from `selectFrom(table).executeTakeFirst()` so the service's
// `selectAll().where().executeTakeFirst()` post-insert can return the row
// it just wrote (matches real Kysely behavior).
/** */
function makeMockDb(): Record<string, unknown> {
  const lastInserted: Record<string, Record<string, unknown>> = {};
  return {
    insertInto: (table: string,) => ({
      values: (row: Record<string, unknown>,) => ({
        execute: async () => {
          lastInserted[table] = row;
        },
      }),
    }),
    selectFrom: (table: string,) => ({
      selectAll: () => ({
        where: () => ({
          executeTakeFirst: async () => lastInserted[table] ?? null,
        }),
      }),
    }),
  };
}

describe("MusicLinkService", () => {
  const db = makeMockDb();
  const service = createMusicLinkService(db as never, { nsfwFilterEnabled: false, },);

  describe("validateUrl", () => {
    test("spotify: accepts open.spotify.com/track/", () => {
      expect(service.validateUrl("https://open.spotify.com/track/abc123",),).toBe("spotify" as MusicService,);
    });

    test("spotify: accepts open.spotify.com/playlist/", () => {
      expect(service.validateUrl("https://open.spotify.com/playlist/abc123",),).toBe("spotify" as MusicService,);
    });

    test("youtube_music: accepts music.youtube.com/watch", () => {
      expect(service.validateUrl("https://music.youtube.com/watch?v=abc123",),).toBe("youtube_music" as MusicService,);
    });

    test("soundcloud: accepts soundcloud.com/", () => {
      expect(service.validateUrl("https://soundcloud.com/user/track",),).toBe("soundcloud" as MusicService,);
    });

    test("apple_music: accepts music.apple.com/", () => {
      expect(service.validateUrl("https://music.apple.com/us/album/name/123",),).toBe("apple_music" as MusicService,);
    });

    test("bandcamp: accepts subdomain.bandcamp.com/", () => {
      expect(service.validateUrl("https://artist.bandcamp.com/track/name",),).toBe("bandcamp" as MusicService,);
    });

    test("accepts plain http URLs (normalized later)", () => {
      expect(service.validateUrl("http://open.spotify.com/track/abc",),).toBe("spotify" as MusicService,);
    });

    test("rejects non-music URLs", () => {
      expect(service.validateUrl("https://example.com/song",),).toBeNull();
    });

    test("rejects empty string", () => {
      expect(service.validateUrl("",),).toBeNull();
    });
  });

  describe("getEmbedHtml", () => {
    test("keeps the iframe src for a legitimate YouTube Music URL", async () => {
      expect(
        await service.getEmbedHtml("https://music.youtube.com/watch?v=dQw4w9WgXcQ", "youtube_music",),
      ).toBe(
        '<iframe src="https://www.youtube.com/watch?v=dQw4w9WgXcQ" width="400" height="80" allow="autoplay" ' +
          'frameborder="0" scrolling="no"></iframe>',
      );
    });

    test("cannot break out of the src attribute with quotes or tags", async () => {
      const html = await service.getEmbedHtml(
        'https://music.youtube.com/watch?v=abc"><script>alert(1)</script>',
        "youtube_music",
      );

      expect(html,).toBe(
        '<iframe src="https://www.youtube.com/watch?v=abc%22%3E%3Cscript%3Ealert(1)%3C/script%3E" ' +
          'width="400" height="80" allow="autoplay" frameborder="0" scrolling="no"></iframe>',
      );

      expect(html,).not.toContain('"><script>',);
    });

    test("emits an inert iframe for javascript: and backtick payloads", async () => {
      const inert = '<iframe src="" width="400" height="80" allow="autoplay" ' +
        'frameborder="0" scrolling="no"></iframe>';

      expect(
        await service.getEmbedHtml("javascript:alert(1)", "youtube_music",),
      ).toBe(inert,);

      expect(
        await service.getEmbedHtml("https://music.youtube.com/watch?v=abc`onload=`alert(1)", "youtube_music",),
      ).toBe(inert,);
    });

    test("falls back when oEmbed JSON is not an object", async () => {
      const originalFetch = globalThis.fetch;
      globalThis.fetch =
        (async () => new Response(JSON.stringify(["bad",],), { status: 200, },)) as unknown as typeof fetch;
      try {
        const html = await service.getEmbedHtml("https://open.spotify.com/track/abc123", "spotify",);
        expect(html,).toContain("<iframe",);
        expect(html,).toContain('src="https://open.spotify.com/track/abc123"',);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe("store", () => {
    test("stores a link and returns row with correct fields", async () => {
      const row = await service.store({
        chatId: "chat-1",
        senderId: "user-1",
        sectionId: null,
        url: "https://open.spotify.com/track/abc",
        service: "spotify",
        metadata: {
          title: "Test Track",
          artist: "Test Artist",
          thumbnailUrl: null,
          durationSecs: null,
          serviceTrackId: "abc",
          serviceUrl: "https://open.spotify.com/track/abc",
          isPlaylist: false,
          trackCount: null,
          explicit: false,
          year: null,
          genre: null,
        },
        embedHtml: '<iframe src="https://open.spotify.com/embed/track/abc"></iframe>',
      },);

      expect(row.id,).toBeDefined();
      expect(row.chat_id,).toBe("chat-1",);
      expect(row.sender_id,).toBe("user-1",);
      expect(row.service,).toBe("spotify",);
      expect(row.title,).toBe("Test Track",);
      expect(row.artist,).toBe("Test Artist",);
    });

    test("explicit=true with nsfwFilterEnabled=false → nsfw_hidden=0", async () => {
      const svc = createMusicLinkService(db as never, { nsfwFilterEnabled: false, },);
      const row = await svc.store({
        chatId: "chat-1",
        senderId: "user-1",
        sectionId: null,
        url: "https://open.spotify.com/track/abc",
        service: "spotify",
        metadata: {
          title: "Explicit Track",
          artist: "Artist",
          thumbnailUrl: null,
          durationSecs: null,
          serviceTrackId: "abc",
          serviceUrl: "https://open.spotify.com/track/abc",
          isPlaylist: false,
          trackCount: null,
          explicit: true,
          year: null,
          genre: null,
        },
        embedHtml: "<iframe></iframe>",
      },);

      expect(row.nsfw_hidden,).toBe(0,);
      expect(row.explicit,).toBe(1,);
    });
  });
});
