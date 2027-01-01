// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser E2E: Character Edit View
 *
 * Verifies the /characters/:id/edit page:
 *  - header renders with the expected data-page attribute
 *  - the edit form htmx-loads from /dynamic/characters/:id/edit-form and
 *    populates the form fields with the seeded character data
 *  - sub-editors (traits) render the seeded trait labels
 *
 * Pre-logs in via seeded data (demo/solo mode).
 */

import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { type BrowserTestContext, createBrowserTest, } from "../../helpers/browser-server";
import { trackPageErrors, } from "../../helpers/htmx-alpine";
import { SEED, } from "../../helpers/seed";

type TestPage = Awaited<ReturnType<BrowserTestContext["browser"]["newPage"]>>;

describe("Character edit view E2E", () => {
  let ctx: BrowserTestContext;

  beforeAll(async () => {
    ctx = await createBrowserTest();
    await ctx.db
      .insertInto("actors",)
      .values({
        id: SEED.character.id,
        actor_type: "character",
        display_name: SEED.character.name,
        user_id: SEED.solo.id,
        owner_id: SEED.solo.id,
        agent_type: "ai",
        description: "Character for E2E testing",
        system_prompt: "You are a test character.",
        settings: JSON.stringify({ abilities: { strength: 12, }, },),
        import_spec: "raw",
        personality: "Helpful test personality",
        appearance: "Nondescript E2E test appearance",
        default_outfit: "everyday",
        outfits: JSON.stringify([{ id: "everyday", name: "Everyday", descriptor: "Simple everyday clothes", },],),
      },)
      .onConflict((oc,) => oc.column("id",).doNothing())
      .execute();

    // seedSolo already inserted this character (settings "{}"), so the
    // insert above no-ops; set the extension payload explicitly.
    await ctx.db
      .updateTable("actors",)
      .set({ settings: JSON.stringify({ abilities: { strength: 12, }, },), },)
      .where("id", "=", SEED.character.id,)
      .execute();

    // Seed a licensing record: the edit form's licensing panel fetches
    // /api/v1/actors/:id/licensing, whose designed 404 ("no license yet") still
    // logs a browser console resource error. Characters configured for
    // publishing carry a license row; mirror that realistic state here.
    const licNow = new Date().toISOString();
    await ctx.db
      .insertInto("character_licensing",)
      .values({
        id: "b3000000-0000-4000-a000-000000000000",
        actor_id: SEED.character.id,
        license_type: "cc0",
        created_at: licNow,
        updated_at: licNow,
      },)
      .onConflict((oc,) => oc.column("id",).doNothing())
      .execute();

    // Seed an availability record: the edit view's availability panel fetches
    // /api/v1/actors/:id/availability, whose designed 404 ("no row yet") still
    // logs a browser console resource error. Same rationale as the license row.
    await ctx.db
      .insertInto("character_availability",)
      .values({
        id: crypto.randomUUID(),
        actor_id: SEED.character.id,
        status: "available",
        created_at: licNow,
        updated_at: licNow,
      },)
      .onConflict((oc,) => oc.column("id",).doNothing())
      .execute();

    // the actor row). Idempotent on re-runs.
    for (const t of [{ id: "kind", label: "Kind", }, { id: "curious", label: "Curious", },]) {
      await ctx.db
        .insertInto("character_permanent_traits",)
        .values({
          id: `b1000000-0000-4000-a000-${t.id.padStart(12, "0",)}`,
          actor_id: SEED.character.id,
          trait_category: "personality",
          trait_name: t.label,
          trait_value: t.label,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },)
        .onConflict((oc,) => oc.column("id",).doNothing())
        .execute();
    }

    // Seed a note so the entities panel has a row to render on load.
    await ctx.db
      .insertInto("actor_notes",)
      .values({
        id: "b2000000-0000-4000-a000-000000000000",
        actor_id: SEED.character.id,
        title: "Eyeball note",
        content: "seeded note body",
        category: "general",
      },)
      .onConflict((oc,) => oc.column("id",).doNothing())
      .execute();
  }, 90_000,);

  afterAll(async () => {
    await ctx?.close();
  },);

  async function gotoEdit(page: TestPage,) {
    await page.goto(`${ctx.url}/characters/${SEED.character.id}/edit`, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    },);

    await page
      .locator("[data-testid='character-edit-header']",)
      .waitFor({ state: "attached", timeout: 30_000, },);

    await page.locator("#character-edit-form",).waitFor({ state: "attached", timeout: 30_000, },);
    // Web-first: wait for the htmx-loaded form's last section to mount
    // instead of a fixed sleep.
    await page
      .locator("[data-testid='actor-panels-section']",)
      .waitFor({ state: "attached", timeout: 30_000, },);
  }

  test("renders header and htmx-loaded edit form for the seeded character", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page,);
    try {
      await gotoEdit(page,);

      // The header has the data-page marker used by the SPA router.
      const header = page.locator("[data-testid='character-edit-header']",);
      await expect(header.getAttribute("data-page",),).resolves.toBe("character-edit",);

      // The form slot htmx-loads from /dynamic/characters/:id/edit-form; once
      // it has loaded, the panel and at least one section must be present.
      const form = page.locator("#character-edit-form",);
      const formHtml = await form.innerHTML();
      expect(formHtml.length,).toBeGreaterThan(0,);
      expect(formHtml,).toContain("Internal Traits",);
      expect(formHtml,).toContain("Sub-resources",);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  test("the emotion-avatar panel re-rolls through the regenerate endpoint", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page,);
    try {
      // The assertion is the request the panel sends, so the generation
      // endpoint is stubbed instead of running a provider-less generation.
      const payloads: Record<string, unknown>[] = [];
      await page.route("**/emotion-avatars/regenerate", async (route,) => {
        payloads.push(route.request().postDataJSON() as Record<string, unknown>,);
        await route.fulfill({
          status: 201,
          contentType: "application/json",
          body: JSON.stringify({ jobId: "job-e2e", },),
        },);
      },);

      await gotoEdit(page,);
      // The sub-resource panels live in a collapsed <details>.
      await page.locator("[data-testid='actor-panels-section'] > summary",).click();

      const panel = page.locator("[data-testid='character-emotion-avatars']",);
      await panel.waitFor({ state: "visible", timeout: 30_000, },);
      await panel.locator("button", { hasText: "Regenerate all", },).click();

      for (let i = 0; i < 100 && payloads.length === 0; i++) { await Bun.sleep(50,); }
      expect(payloads[0],).toEqual({ replace: "slot", },);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  // Regression (fe-eyeball-a O1): the traits/emotion/entities/extension
  // factories self-invoked their loaders during x-data evaluation, on the
  // raw pre-proxy object, so async writes bypassed Alpine's reactive traps
  // and the panels stayed frozen on their initial state until a click
  // re-ran a loader through the proxy. Panels must render on load with no
  // panel button pressed (expanding <details> is not a panel interaction).
  test("sub-resource panels render seeded rows on load without a click", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page,);
    try {
      await gotoEdit(page,);
      await page.locator("[data-testid='actor-panels-section'] > summary",).click();

      // Traits: seeded permanent-trait rows render.
      await page
        .locator("[data-testid='character-traits'] tbody",)
        .getByText("Curious", { exact: true, },)
        .first()
        .waitFor({ state: "visible", timeout: 30_000, },);

      // Entities: seeded note row renders in the notes list.
      await page
        .locator("[data-testid='notes-list']",)
        .getByText("Eyeball note", { exact: true, },)
        .first()
        .waitFor({ state: "visible", timeout: 30_000, },);

      // Emotion avatars: the initial jobs load settles (Loading... hides).
      await page
        .locator("[data-testid='character-emotion-avatars'] p", { hasText: "Loading", },)
        .waitFor({ state: "hidden", timeout: 30_000, },);

      // Extension editor: the payload textarea hydrates from settings.
      const payload = page.locator("[data-testid='extension-editor-payload']",);
      let value = "";
      for (let i = 0; i < 100 && !value.includes("strength",); i++) {
        value = await payload.inputValue();
        if (!value.includes("strength",)) { await Bun.sleep(50,); }
      }

      expect(value,).toContain("strength",);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);
});
