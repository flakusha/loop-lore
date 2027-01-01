// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * JSON negotiation for the shell pages in `view-serving.ts`: an
 * `Accept: application/json` caller gets the pure view-model, every other
 * caller gets byte-identical HTML to the pre-negotiation serving code.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import {
  serveCharacterChat,
  serveCharacterChatList,
  serveCharacterEdit,
  serveView,
  serveWorldDetail,
  serveWorldEdit,
  serveWorldsList,
} from "./view-serving";

const jsonRequest = (): Request => new Request("http://localhost/", { headers: { Accept: "application/json", }, },);
const htmlRequest = (): Request => new Request("http://localhost/", { headers: { Accept: "text/html", }, },);

describe("view-serving — JSON negotiation (no DB)", () => {
  test("serveView returns the static-page view-model as JSON", async () => {
    const res = serveView("blog", false, null, null, jsonRequest(),);
    expect(res,).not.toBeNull();
    expect(res!.headers.get("content-type",),).toContain("application/json",);
    expect(await res!.json(),).toEqual({ viewName: "blog", title: "Blog", },);
  });

  test("serveView maps the assets alias to gallery in the JSON model", async () => {
    const res = serveView("assets", false, null, null, jsonRequest(),);
    expect(await res!.json(),).toEqual({ viewName: "gallery", title: "Gallery", },);
  });

  test("serveView HTML is unchanged for non-JSON Accept and no request", async () => {
    const withHtmlAccept = await serveView("blog", true, null, null, htmlRequest(),)!.text();
    const withoutRequest = await serveView("blog", true,)!.text();
    expect(withHtmlAccept,).toBe(withoutRequest,);
    expect(withHtmlAccept,).not.toContain("application/json",);
  });

  test("serveView still returns null for a disallowed view, JSON or not", () => {
    expect(serveView("blog-nope", false, null, null, jsonRequest(),),).toBeNull();
  });

  test("serveWorldsList inherits serveView negotiation", async () => {
    const res = serveWorldsList(false, null, null, jsonRequest(),);
    expect(await res!.json(),).toEqual({ viewName: "worlds", title: "Worlds", },);
  });

  test("serveCharacterChatList returns slug + title as JSON; HTML still substitutes the escaped slug", async () => {
    const res = serveCharacterChatList("aria", true, null, null, jsonRequest(),);
    expect(await res!.json(),).toEqual({ slug: "aria", title: "aria — Chats", },);

    const html = await serveCharacterChatList('a<b>&"c', true, null, null, htmlRequest(),)!.text();
    expect(html,).toContain("a%3Cb%3E%26%22c",);
    expect(html,).not.toContain('a<b>&"c',);
  });

  test("serveCharacterChat returns slug + chatId + title as JSON", async () => {
    const res = serveCharacterChat("aria", "chat-1", false, null, null, jsonRequest(),);
    expect(await res!.json(),).toEqual({ slug: "aria", chatId: "chat-1", title: "aria — Chat", },);
  });

  test("serveCharacterChat HTML is unchanged for non-JSON Accept", async () => {
    const withHtmlAccept = await serveCharacterChat("aria", "chat-1", true, null, null, htmlRequest(),)!.text();
    const withoutRequest = await serveCharacterChat("aria", "chat-1", true,)!.text();
    expect(withHtmlAccept,).toBe(withoutRequest,);
  });
});

describe("view-serving — JSON negotiation (DB shell pages)", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: "owner" as never, },);
    await insertWorlds(db, "owner", "World One", { id: "world-1", },);
    await insertActors(db, "Aria", { id: "actor-1", user_id: "owner" as never, },);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  test("serveWorldDetail returns worldId + canEditLicense as JSON for the owner", async () => {
    const res = await serveWorldDetail("world-1", db, false, "owner", null, jsonRequest(), undefined, "user",);
    expect(res,).not.toBeNull();
    expect(await res!.json(),).toEqual({ worldId: "world-1", canEditLicense: true, title: "World — Details", },);
  });

  test("serveWorldDetail HTML is unchanged for non-JSON Accept", async () => {
    const withHtmlAccept =
      await (await serveWorldDetail("world-1", db, true, "owner", null, htmlRequest(), undefined, "user",))!.text();

    // Identical args except the request: userRole drives canEditLicense
    // (requireWorldOwner), so dropping it here would itself change the HTML.
    const withoutRequest = await (await serveWorldDetail("world-1", db, true, "owner", null, null, undefined, "user",))!
      .text();

    expect(withHtmlAccept,).toBe(withoutRequest,);
    expect(withHtmlAccept,).toContain("world-1",);
  });

  test("serveWorldEdit returns worldId + title as JSON", async () => {
    const res = await serveWorldEdit("world-1", db, false, "owner", null, jsonRequest(),);
    expect(await res!.json(),).toEqual({ worldId: "world-1", title: "Edit World", },);
  });

  // Original behavior: serveWorldEdit existence-checks first, but
  // notFoundView -> respond is a plain 200 text/html Response (no status arg),
  // so a missing world is a 200 HTML shell, not a 404 and never JSON.
  test("serveWorldEdit still serves the HTML not-found shell for a missing world, JSON caller included", async () => {
    const res = await serveWorldEdit("world-nope", db, false, "owner", null, jsonRequest(),);
    expect(res!.status,).toBe(200,);
    expect(res!.headers.get("content-type",),).toContain("text/html",);
    expect(await res!.text(),).toContain("World not found",);
  });

  test("serveCharacterEdit returns characterId + title as JSON", async () => {
    const res = await serveCharacterEdit("actor-1", db, false, "owner", null, jsonRequest(),);
    expect(await res!.json(),).toEqual({ characterId: "actor-1", title: "Edit Character", },);
  });

  test("serveCharacterEdit HTML is unchanged for non-JSON Accept", async () => {
    const withHtmlAccept = await (await serveCharacterEdit("actor-1", db, true, "owner", null, htmlRequest(),))!.text();
    const withoutRequest = await (await serveCharacterEdit("actor-1", db, true, "owner",))!.text();
    expect(withHtmlAccept,).toBe(withoutRequest,);
  });

  // Same as serveWorldEdit above: existence check exists at HEAD, but
  // notFoundView/respond answers 200 text/html — assert that, not a 404.
  test("serveCharacterEdit still serves the HTML not-found shell for a missing character, JSON caller included", async () => {
    const res = await serveCharacterEdit("actor-nope", db, false, "owner", null, jsonRequest(),);
    expect(res!.status,).toBe(200,);
    expect(res!.headers.get("content-type",),).toContain("text/html",);
    expect(await res!.text(),).toContain("Character not found",);
  });
});
