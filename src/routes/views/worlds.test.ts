/**
 * Tests for world view serving functions (list + detail content).
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertChats,
  insertChatSetupTemplates,
  insertLocations,
  insertUsers,
  insertWorldLicenses,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { serveWorldDetail, } from "./view-serving";
import { serveWorldDetailContent, serveWorldsListDb, } from "./worlds";

describe("views/worlds", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: "owner" as never, },);
    await insertUsers(db, "admin", "Admin", { id: "admin" as never, },);
    await insertUsers(db, "other", "Other", { id: "other" as never, },);
  },);

  afterAll(async () => {
    await db.destroy();
    sqlite.close();
  },);

  describe("serveWorldsListDb", () => {
    test("returns empty state when no worlds exist", async () => {
      const res = await serveWorldsListDb(db, null, null,);
      const html = await res.text();
      expect(html,).toContain("No worlds found",);
    });

    test("non-admin user only sees their own worlds", async () => {
      await insertWorlds(db, "owner", "Mine", { id: "w-mine" as never, },);
      await insertWorlds(db, "other", "Theirs", { id: "w-theirs" as never, },);

      const html = await (await serveWorldsListDb(db, "owner", "user",)).text();
      expect(html,).toContain("world-card-w-mine",);
      expect(html,).not.toContain("world-card-w-theirs",);
    });

    test("admin sees all worlds sorted by name", async () => {
      const html = await (await serveWorldsListDb(db, "admin", "admin",)).text();
      expect(html,).toContain("world-card-w-mine",);
      expect(html,).toContain("world-card-w-theirs",);
      expect(html.indexOf("world-card-w-mine",),).toBeLessThan(html.indexOf("world-card-w-theirs",),);
    });

    test("escapes world name and description", async () => {
      await insertWorlds(db, "owner", "<b>X</b>", {
        id: "w-xss" as never,
        description: "<script>s</script>",
      },);

      const html = await (await serveWorldsListDb(db, "owner", "user",)).text();
      expect(html,).toContain("&lt;b&gt;X&lt;/b&gt;",);
      expect(html,).toContain("&lt;script&gt;s&lt;/script&gt;",);
    });

    test("localizes license summaries through the passed translator", async () => {
      await insertWorlds(db, "owner", "Localized", { id: "w-l10n" as never, },);
      await insertWorldLicenses(db, "w-l10n", {
        spdx_or_custom: "spdx",
        spdx_id: "MIT",
        allowed_use: JSON.stringify(["view",],),
      },);

      const translate = (
        key: string,
      ) => ({ "worlds.license.kindSpdx": "Identifiant SPDX", "worlds.license.useFlags.view": "Lecture", }[
        key
      ] ?? key);

      const html = await (await serveWorldsListDb(db, "owner", "user", translate,)).text();
      expect(html,).toContain("⚖ Identifiant SPDX MIT",);
      expect(html,).toContain("✓ Lecture",);
    });
  });

  describe("serveWorldDetailContent", () => {
    test("returns world-not-found for missing world", async () => {
      const html = await (await serveWorldDetailContent("missing", db, "owner", "user",)).text();
      expect(html,).toContain("World not found",);
    });

    test("blocks non-owner non-admin users", async () => {
      const html = await (await serveWorldDetailContent("w-mine", db, "other", "user",)).text();
      expect(html,).toContain("World not found",);
    });

    test("renders detail with escaped fields and location list", async () => {
      await insertLocations(db, "w-mine", "Village", { id: "loc-1" as never, description: "quiet <&>", },);
      await insertChatSetupTemplates(db, "template-world", "World Template", { id: "template-world" as never, },);
      await insertChatSetupTemplates(db, "template-quest", "Quest Template", {
        id: "template-quest" as never,
        features: JSON.stringify(["combat", "loot",],),
      },);

      await insertChats(db, "Campaign", "owner", {
        id: "ch-1" as never,
        world_id: "w-mine",
        current_location_id: "loc-1",
        template_id: "template-world",
        visibility: "public" as never,
      },);

      const html = await (await serveWorldDetailContent("w-mine", db, "owner", "user",)).text();
      expect(html,).toContain("Village",);
      expect(html,).toContain("World Template",);
      // The locations JSON is HTML-escaped into the x-data attribute, so the
      // JSON quotes arrive as &quot; in the served markup.
      expect(html,).toContain("&quot;templateIsDefault&quot;:true",);
    });

    test("marks location with non-default template and includes features json", async () => {
      await insertLocations(db, "w-theirs", "Outpost", { id: "loc-2" as never, },);
      await insertChats(db, "Side", "owner", {
        id: "ch-2" as never,
        world_id: "w-theirs",
        current_location_id: "loc-2",
        template_id: "template-quest",
        visibility: "public" as never,
      },);

      const html = await (await serveWorldDetailContent("w-theirs", db, "admin", "admin",)).text();
      expect(html,).toContain("&quot;templateName&quot;:&quot;Quest Template&quot;",);
      expect(html,).toContain("&quot;templateIsDefault&quot;:false",);
      expect(html,).toContain("combat",);
      expect(html,).toContain("loot",);
    });

    test("a quote + tag worldId cannot break out of the x-data attribute", async () => {
      const payload = `';"</script><img src=x onerror=alert(1)>`;
      await insertWorlds(db, "owner", "Payload World", { id: payload as never, },);

      const html = await (await serveWorldDetailContent(payload, db, "owner", "user",)).text();

      // The id is a JSON string value now: its double quotes are HTML-entity
      // encoded for the attribute and its angles are JSON unicode escapes.
      expect(html,).toContain('x-data="worldDetail({ worldId: &quot;',);
      expect(html,).not.toContain("worldId: '",);
      expect(html,).not.toContain("</script>",);
      expect(html,).not.toContain("<img src=x",);
      expect(html,).toContain("\\u003c/script\\u003e",);
    });
  });

  describe("serveWorldDetail (view-serving.ts substitution)", () => {
    test("substitutes EVERY {{worldId}} placeholder in the detail view", async () => {
      await insertWorlds(db, "owner", "Sub World", { id: "w-sub" as never, },);
      const res = await serveWorldDetail("w-sub", db, false, "owner", null, null,);
      expect(res,).not.toBeNull();
      const html = await res!.text();
      // The detail view references {{worldId}} in multiple places (refresh,
      // export, edit-modal, data-world-id, hx-get) — the single-occurrence
      // replace() used to leave the rest as literal placeholders. replaceAll
      // must substitute them all.
      expect(html,).not.toContain("{{worldId}}",);
      expect(html,).not.toContain("{{worldCanEdit}}",);
      expect(html,).toContain("w-sub",);
    });

    test("renders canEditLicense only for world owners or admins", async () => {
      await insertWorlds(db, "owner", "Gate World", { id: "w-gate" as never, },);

      const ownerHtml = await (await serveWorldDetail(
        "w-gate",
        db,
        false,
        "owner",
        null,
        null,
        undefined,
        "user",
      ))!.text();

      expect(ownerHtml,).toContain("canEditLicense: 'true' === 'true'",);

      const adminHtml = await (await serveWorldDetail(
        "w-gate",
        db,
        false,
        "admin",
        null,
        null,
        undefined,
        "admin",
      ))!.text();

      expect(adminHtml,).toContain("canEditLicense: 'true' === 'true'",);

      const viewerHtml = await (await serveWorldDetail(
        "w-gate",
        db,
        false,
        "other",
        null,
        null,
        undefined,
        "user",
      ))!.text();

      expect(viewerHtml,).toContain("canEditLicense: 'false' === 'true'",);

      const noRoleHtml = await (await serveWorldDetail(
        "w-gate",
        db,
        false,
        "owner",
        null,
        null,
        undefined,
        null,
      ))!.text();

      expect(noRoleHtml,).toContain("canEditLicense: 'false' === 'true'",);
    });

    test("escapes a quote + tag worldId in every view placeholder", async () => {
      const payload = `w2';"</script><img src=y onerror=alert(2)>`;
      await insertWorlds(db, "owner", "Payload World 2", { id: payload as never, },);

      const res = await serveWorldDetail(payload, db, false, "owner", null, null,);
      expect(res,).not.toBeNull();
      const html = await res!.text();
      const line = html.split("\n",).find((l,) => l.includes("worldTimelineBar(",)) ?? "";

      // The layout has legitimate <script> tags, so scope the assertion to the
      // worldId-bearing attribute. Entities decode before Alpine evals the
      // expression: the quote must be a JS unicode escape, not `&#39;`.
      expect(line,).toContain("\\u0027",);
      expect(line,).toContain("&quot;",);
      expect(line,).toContain("&lt;/script&gt;",);
      expect(line,).not.toContain("</script>",);
      expect(line,).not.toContain("<img src=y",);
      expect(line,).not.toContain("&#39;",);
    });
  });
});
