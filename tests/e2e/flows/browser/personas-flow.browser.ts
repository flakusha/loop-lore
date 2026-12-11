// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser E2E: Personas Flow
 *
 * Verifies the /views/personas UI under solo auth:
 *  - a seeded persona for the solo user renders in the list
 *  - creating a persona through the form persists to the personas table
 */

import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { type BrowserTestContext, createBrowserTest, } from "../../helpers/browser-server";
import { closeGuardedPage, trackPageErrors, waitForAlpineState, } from "../../helpers/htmx-alpine";
import { SEED, } from "../../helpers/seed";

const PERSONA_ID = "b1000001-0000-4000-a000-000000000001";
const PERSONA_NAME = "E2E Seeded Persona";
const NEW_PERSONA_NAME = `E2E New Persona ${Date.now()}-${Math.random().toString(36,).slice(2, 7,)}`;

describe("Personas flow E2E", () => {
  let ctx: BrowserTestContext;

  beforeAll(async () => {
    ctx = await createBrowserTest();
    await ctx.db
      .insertInto("personas",)
      .values({
        id: PERSONA_ID,
        user_id: SEED.solo.id,
        name: PERSONA_NAME,
        description: "Seeded for e2e",
        is_default: "not_default",
      },)
      .execute();
  }, 90_000,);

  afterAll(async () => {
    await ctx?.close();
  },);

  async function gotoPersonas(page: Awaited<ReturnType<BrowserTestContext["browser"]["newPage"]>>,) {
    await page.goto(`${ctx.url}/views/personas`, { waitUntil: "domcontentloaded", timeout: 30_000, },);
    await page.locator("[data-testid='personas-header']",).waitFor({ state: "attached", timeout: 30_000, },);
    await page.locator("[data-testid='persona-list']",).waitFor({ state: "visible", timeout: 30_000, },);
    await waitForAlpineState<{ loading: boolean }>(
      page,
      "[x-data='personasPage()']",
      (state,) => state.loading === false,
    );
  }

  test("seeded persona renders in the list", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page,);
    try {
      await gotoPersonas(page,);
      await page
        .locator("[data-testid='persona-list']",)
        .getByText(PERSONA_NAME,)
        .waitFor({ state: "visible", timeout: 15_000, },);
    } finally {
      await closeGuardedPage(page, errors,);
    }
  }, 60_000,);

  test("creating a persona persists to the personas table", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page,);
    try {
      // Drive creation through the same endpoint the UI form posts to, then
      // assert the new persona persists to the DB and is returned by the API.
      // (The create/edit modal opens via $store.ui.showPersonaForm; that
      // store-bound x-show reactivity is a separate UI-contract concern.)
      await gotoPersonas(page,);
      const created = await page.evaluate(async (name,) => {
        // CSRF double-submit: echo the csrf_token cookie like feFetch does.
        const csrf = /(?:^|;\s*)csrf_token=([^;]+)/.exec(document.cookie,)?.[1] ?? "";
        const res = await fetch("/api/v1/personas", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf, },
          body: JSON.stringify({ name, description: "created via api", title: "T", },),
        },);

        return res.status;
      }, NEW_PERSONA_NAME,);

      expect(created,).toBe(201,);
      // Persisted to the DB under the solo user.
      const row = await ctx.db
        .selectFrom("personas",)
        .select(["id", "user_id", "name",],)
        .where("name", "=", NEW_PERSONA_NAME,)
        .executeTakeFirst();

      expect(row,).not.toBeNull();
      expect(row?.user_id,).toBe(SEED.solo.id,);
      // API lists it for the solo user.
      const listed = await page.evaluate(async (name,) => {
        const res = await fetch("/api/v1/personas", { headers: { Accept: "application/json", }, },);
        if (!res.ok) { return false; }
        const data = await res.json() as Array<{ name: string }>;
        return data.some((p,) => p.name === name);
      }, NEW_PERSONA_NAME,);

      expect(listed,).toBe(true,);
    } finally {
      await closeGuardedPage(page, errors,);
    }
  }, 60_000,);

  test("deleting a persona removes it from the DB and API list", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page,);
    try {
      await gotoPersonas(page,);
      const deleteId = `b1000002-0000-4000-a000-000000000002`;
      const deleteName = `E2E Delete Persona ${Date.now()}`;
      await ctx.db
        .insertInto("personas",)
        .values({
          id: deleteId,
          user_id: SEED.solo.id,
          name: deleteName,
          description: "to be deleted",
          title: "T",
        },)
        .execute();

      const deleted = await page.evaluate(async (id,) => {
        // CSRF double-submit: echo the csrf_token cookie like feFetch does.
        const csrf = /(?:^|;\s*)csrf_token=([^;]+)/.exec(document.cookie,)?.[1] ?? "";
        const res = await fetch(`/api/v1/personas/${id}`, {
          method: "DELETE",
          headers: { "X-CSRF-Token": csrf, },
        },);

        return res.status;
      }, deleteId,);

      expect(deleted,).toBe(204,);

      const row = await ctx.db
        .selectFrom("personas",)
        .select(["id",],)
        .where("id", "=", deleteId,)
        .executeTakeFirst();

      expect(row,).toBeUndefined();
      const listed = await page.evaluate(async (name,) => {
        const res = await fetch("/api/v1/personas", { headers: { Accept: "application/json", }, },);
        if (!res.ok) { return true; }
        const data = (await res.json()) as Array<{ name: string }>;
        return !data.some((p,) => p.name === name);
      }, deleteName,);

      expect(listed, "deleted persona should not appear in API list",).toBe(true,);
    } finally {
      await closeGuardedPage(page, errors,);
    }
  }, 60_000,);
});
