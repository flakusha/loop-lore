// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser E2E: Memory Panel CRUD + Audit (B2)
 *
 * Resource contract (parallel-safe by construction):
 *  - Creates its OWN chat, participant actor, and actor_memories rows under
 *    fresh randomUUID ids in beforeAll; content strings are unique per run.
 *  - Writes only DB rows (harness transaction scope); creates no files or
 *    uploads; the per-file browser server is torn down in afterAll.
 *  - Passes alone and in any order relative to other browser files.
 *
 * Empirical state (2026-12-21):
 *  - The memories list response-envelope mismatch is fixed: loadMemories()
 *    reads `data.data`, GET .../memories returns the jsonPaginated envelope,
 *    and rows created through the panel render immediately because
 *    createMemory() unshifts the POST response.
 *  - The chat-header memory toggle dispatches the `toggle-memory-panel`
 *    event that chat-panels.ts listens to for loadMemories(), so opening the
 *    panel fetches GET /api/v1/actors/:id/memories and renders persisted
 *    rows (including pending review rows).
 * Implemented: create, inline edit, pin, delete, audit tab, approve/reject
 * (real UI plus persisted-state assertions).
 */

import { insertActorMemories, } from "@/test-utils/insert-helpers";
import type { Page, } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { type BrowserTestContext, createBrowserTest, } from "../../helpers/browser-server";
import { trackPageErrors, waitForAlpineReady, } from "../../helpers/htmx-alpine";
import { SEED, } from "../../helpers/seed";

const ERROR_ALLOWLIST = [
  /404 \(Not Found\)/,
  /401 \(Unauthorized\)/,
  /Failed to load resource/,
  // Cross-test noise: a sibling test's chat auto-generation failure is logged
  // through the frontend.error console channel while this file runs.
  /frontend\.error/,
  /Auto-generation failed/,
];

describe("Memory panel CRUD + audit (B2)", () => {
  let ctx: BrowserTestContext;
  let chatId: string;
  /** The character actor whose memories the panel edits. */
  let actorId: string;

  const runTag = crypto.randomUUID().slice(0, 8,);

  /** Open the chat and the memory panel (group chat so participants load). */
  async function openMemoryPanel(page: Awaited<ReturnType<BrowserTestContext["browser"]["newPage"]>>,) {
    await page.goto(`${ctx.url}/views/chat?chatid=${chatId}`, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    },);

    await page.locator("[data-testid='chat-header']",).waitFor({ state: "attached", timeout: 30_000, },);
    await waitForAlpineReady(page, 15_000,);
    // The header toggle dispatches `toggle-memory-panel`, whose listener is
    // installed at the end of chatState init(); wait for it before clicking.
    await page.waitForFunction(
      () => {
        const el = document.querySelector<HTMLElement>("[x-data='chatState()']",);
        if (!el) { return false; }
        const d = window.Alpine.$data(el,) as { _toggleMemoryPanelHandler?: unknown };
        return !!d._toggleMemoryPanelHandler;
      },
      undefined,
      { timeout: 15_000, },
    );

    await page.locator("[data-testid='toggle-memory-panel']",).click();
    await page.locator("[data-testid='memory-panel']",).waitFor({ state: "visible", timeout: 10_000, },);
    // The character actor must resolve (this is exactly what fails in direct
    // chats — see BUG-memory-panel-fully-inert-in-direct-chats-participants-never-).
    await page.waitForFunction(
      () => {
        const el = document.querySelector<HTMLElement>("[x-data='chatState()']",);
        if (!el) { return false; }

        const d = window.Alpine.$data(el,) as {
          _getCharacterActorId?: () => string | null;
        };

        return !!d._getCharacterActorId?.();
      },
      undefined,
      { timeout: 15_000, },
    );
  }

  /** Create a memory through the panel form and wait for its row to render. */
  async function createMemoryInPanel(
    page: Page,
    content: string,
  ) {
    const panel = page.locator("[data-testid='memory-panel']",);
    await panel.locator("button",).filter({ hasText: "Add Memory", },).click();
    await page.locator("#memory-create-input",).fill(content,);
    await panel.locator("button",).filter({ hasText: "Save", },).first().click();
    await panel.getByText(content, { exact: true, },).waitFor({ state: "visible", timeout: 15_000, },);
    return panel;
  }

  /** The flex header of a rendered memory row (content + action buttons). */
  function memoryRow(
    page: Page,
    content: string,
  ) {
    return page.locator("[data-testid='memory-panel']",).getByText(content, { exact: true, },).locator("..",);
  }

  beforeAll(async () => {
    ctx = await createBrowserTest();

    chatId = crypto.randomUUID();
    actorId = crypto.randomUUID();

    // Group chat: only group chats load chat participants, which the memory
    // panel needs to resolve the character actor (see
    // BUG-memory-panel-fully-inert-in-direct-chats-participants-never-).
    await ctx.db
      .insertInto("chats",)
      .values({
        id: chatId,
        name: `Memory E2E ${runTag}`,
        type: "group",
        mode: "story",
        created_by: SEED.solo.id,
      },)
      .execute();

    await ctx.db
      .insertInto("chat_participants",)
      .values({ chat_id: chatId, actor_id: SEED.solo.id, role_in_chat: "owner", },)
      .execute();

    // Character actor owned by the solo user so _canWriteActiveTab() passes.
    await ctx.db
      .insertInto("actors",)
      .values({
        id: actorId,
        actor_type: "character",
        display_name: `Memory E2E Character ${runTag}`,
        user_id: SEED.solo.id,
        owner_id: SEED.solo.id,
        agent_type: "ai",
        settings: "{}",
        import_spec: "raw",
      },)
      .execute();

    await ctx.db
      .insertInto("chat_participants",)
      .values({ chat_id: chatId, actor_id: actorId, role_in_chat: "member", },)
      .execute();
  }, 90_000,);

  afterAll(async () => {
    await ctx?.close();
  },);

  test("creating a memory through the panel form persists a row", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: ERROR_ALLOWLIST, },);

    try {
      await openMemoryPanel(page,);

      const content = `mem-created-${runTag}`;
      await page.locator("[data-testid='memory-panel'] button",).filter({ hasText: "Add Memory", },).click();
      await page.locator("#memory-create-input",).fill(content,);
      // The create form's Save button sits next to a Cancel button.
      await page
        .locator("[data-testid='memory-panel'] button",)
        .filter({ hasText: "Save", },)
        .first()
        .click();

      // Persisted: the actor_memories row exists for the character actor.
      const start = Date.now();
      let row = await ctx.db
        .selectFrom("actor_memories",)
        .selectAll()
        .where("actor_id", "=", actorId,)
        .where("content", "=", content,)
        .executeTakeFirst();

      while (!row && Date.now() - start < 15_000) {
        await Bun.sleep(100,);
        row = await ctx.db
          .selectFrom("actor_memories",)
          .selectAll()
          .where("actor_id", "=", actorId,)
          .where("content", "=", content,)
          .executeTakeFirst();
      }

      expect(row,).not.toBeNull();
      expect(row!.review_status,).toBe("committed",);

      // The create route records a `create` audit row for the new memory.
      const auditRows = await ctx.db
        .selectFrom("memory_audit_log",)
        .select(["action", "actor_id", "user_id",],)
        .where("memory_id", "=", row!.id,)
        .execute();

      expect(auditRows.map((audit,) => audit.action),).toEqual(["create",],);
      expect(auditRows[0]!.actor_id,).toBe(actorId,);
      expect(auditRows[0]!.user_id,).toBe(SEED.solo.id,);
      // The created row renders in the panel immediately (createMemory()
      // unshifts the POST response).
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  test("saving an inline edit persists the new content", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: ERROR_ALLOWLIST, },);

    try {
      await openMemoryPanel(page,);
      const original = `mem-edit-before-${runTag}`;
      const panel = await createMemoryInPanel(page, original,);
      const updated = `mem-edit-after-${runTag}`;

      await memoryRow(page, original,).getByRole("button", { name: "Edit", exact: true, },).click();
      const editArea = panel.locator("textarea[id^='memory-edit-']",);
      await editArea.waitFor({ state: "visible", timeout: 10_000, },);
      await editArea.fill(updated,);
      await editArea.locator("..",).getByRole("button", { name: "Save", exact: true, },).click();

      const start = Date.now();
      let row = await ctx.db
        .selectFrom("actor_memories",)
        .selectAll()
        .where("actor_id", "=", actorId,)
        .where("content", "=", updated,)
        .executeTakeFirst();

      while (!row && Date.now() - start < 15_000) {
        await Bun.sleep(100,);
        row = await ctx.db
          .selectFrom("actor_memories",)
          .selectAll()
          .where("actor_id", "=", actorId,)
          .where("content", "=", updated,)
          .executeTakeFirst();
      }

      expect(row,).not.toBeNull();
      expect(row!.content,).toBe(updated,);
      await panel.getByText(updated, { exact: true, },).waitFor({ state: "visible", timeout: 10_000, },);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  test("pinning a memory persists the pinned flag", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: ERROR_ALLOWLIST, },);

    try {
      await openMemoryPanel(page,);
      const content = `mem-pin-${runTag}`;
      await createMemoryInPanel(page, content,);

      await memoryRow(page, content,).getByRole("button", { name: "Pin", exact: true, },).click();

      const start = Date.now();
      let row = await ctx.db
        .selectFrom("actor_memories",)
        .selectAll()
        .where("actor_id", "=", actorId,)
        .where("content", "=", content,)
        .executeTakeFirst();

      while (row?.pinned !== "pinned" && Date.now() - start < 15_000) {
        await Bun.sleep(100,);
        row = await ctx.db
          .selectFrom("actor_memories",)
          .selectAll()
          .where("actor_id", "=", actorId,)
          .where("content", "=", content,)
          .executeTakeFirst();
      }

      expect(row,).not.toBeNull();
      expect(row!.pinned,).toBe("pinned",);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  test("approving a pending memory persists review_status committed", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: ERROR_ALLOWLIST, },);

    try {
      const content = `mem-pending-approve-${runTag}`;
      const memoryId = crypto.randomUUID();
      await insertActorMemories(ctx.db, actorId, content, {
        id: memoryId,
        review_status: "pending",
      },);

      await openMemoryPanel(page,);
      const panel = page.locator("[data-testid='memory-panel']",);
      await panel.getByText(content, { exact: true, },).waitFor({ state: "visible", timeout: 15_000, },);
      await panel.locator("button[title='Approve']:visible",).click();

      const start = Date.now();
      let row = await ctx.db
        .selectFrom("actor_memories",)
        .select("review_status",)
        .where("id", "=", memoryId,)
        .executeTakeFirst();

      while (row?.review_status !== "committed" && Date.now() - start < 15_000) {
        await Bun.sleep(100,);
        row = await ctx.db
          .selectFrom("actor_memories",)
          .select("review_status",)
          .where("id", "=", memoryId,)
          .executeTakeFirst();
      }

      expect(row,).toBeDefined();
      expect(row!.review_status,).toBe("committed",);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  test("rejecting a pending memory persists review_status rejected", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: ERROR_ALLOWLIST, },);

    try {
      const content = `mem-pending-reject-${runTag}`;
      const memoryId = crypto.randomUUID();
      await insertActorMemories(ctx.db, actorId, content, {
        id: memoryId,
        review_status: "pending",
      },);

      await openMemoryPanel(page,);
      const panel = page.locator("[data-testid='memory-panel']",);
      await panel.getByText(content, { exact: true, },).waitFor({ state: "visible", timeout: 15_000, },);
      await panel.locator("button[title='Reject']:visible",).click();

      const start = Date.now();
      let row = await ctx.db
        .selectFrom("actor_memories",)
        .select("review_status",)
        .where("id", "=", memoryId,)
        .executeTakeFirst();

      while (row?.review_status !== "rejected" && Date.now() - start < 15_000) {
        await Bun.sleep(100,);
        row = await ctx.db
          .selectFrom("actor_memories",)
          .select("review_status",)
          .where("id", "=", memoryId,)
          .executeTakeFirst();
      }

      expect(row,).toBeDefined();
      expect(row!.review_status,).toBe("rejected",);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  test("deleting a memory removes the row and the panel entry", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: ERROR_ALLOWLIST, },);

    try {
      await openMemoryPanel(page,);
      const content = `mem-delete-${runTag}`;
      const panel = await createMemoryInPanel(page, content,);
      const created = await ctx.db
        .selectFrom("actor_memories",)
        .select("id",)
        .where("actor_id", "=", actorId,)
        .where("content", "=", content,)
        .executeTakeFirst();

      expect(created,).not.toBeUndefined();

      await memoryRow(page, content,).getByRole("button", { name: "Delete", exact: true, },).click();
      await panel.getByText(content, { exact: true, },).waitFor({ state: "detached", timeout: 15_000, },);

      const start = Date.now();
      let remaining = await ctx.db
        .selectFrom("actor_memories",)
        .select("id",)
        .where("id", "=", created!.id,)
        .executeTakeFirst();

      while (remaining && Date.now() - start < 15_000) {
        await Bun.sleep(100,);
        remaining = await ctx.db
          .selectFrom("actor_memories",)
          .select("id",)
          .where("id", "=", created!.id,)
          .executeTakeFirst();
      }

      expect(remaining,).toBeUndefined();
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  test("audit tab lists this session's CRUD rows and the action filter narrows them", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: ERROR_ALLOWLIST, },);

    try {
      await openMemoryPanel(page,);
      const content = `mem-audit-${runTag}`;
      const panel = await createMemoryInPanel(page, content,);
      const created = await ctx.db
        .selectFrom("actor_memories",)
        .select("id",)
        .where("actor_id", "=", actorId,)
        .where("content", "=", content,)
        .executeTakeFirst();

      expect(created,).not.toBeUndefined();
      const memoryId = created!.id;

      // Pin -> audit action pin.
      await memoryRow(page, content,).getByRole("button", { name: "Pin", exact: true, },).click();
      const pinStart = Date.now();
      let pinnedRow = await ctx.db
        .selectFrom("actor_memories",)
        .select("pinned",)
        .where("id", "=", memoryId,)
        .executeTakeFirstOrThrow();

      while (pinnedRow.pinned !== "pinned" && Date.now() - pinStart < 15_000) {
        await Bun.sleep(100,);
        pinnedRow = await ctx.db
          .selectFrom("actor_memories",)
          .select("pinned",)
          .where("id", "=", memoryId,)
          .executeTakeFirstOrThrow();
      }

      expect(pinnedRow.pinned,).toBe("pinned",);

      // Inline edit -> audit action modify.
      const updated = `mem-audit-edited-${runTag}`;
      await memoryRow(page, content,).getByRole("button", { name: "Edit", exact: true, },).click();
      const editArea = panel.locator("textarea[id^='memory-edit-']",);
      await editArea.waitFor({ state: "visible", timeout: 10_000, },);
      await editArea.fill(updated,);
      await editArea.locator("..",).getByRole("button", { name: "Save", exact: true, },).click();
      await panel.getByText(updated, { exact: true, },).waitFor({ state: "visible", timeout: 15_000, },);

      await page.locator("[data-testid='memory-tab-audit']",).click();
      await page.locator("[data-testid='memory-audit-panel']",).waitFor({ state: "visible", timeout: 10_000, },);

      const rowsLocator = page.locator("[data-testid='memory-audit-row']",);
      const listStart = Date.now();
      let rowsText = await rowsLocator.allInnerTexts();
      while (
        Date.now() - listStart < 15_000 &&
        !(
          rowsText.some((t,) => t.includes(memoryId,) && t.includes("Pinned",)) &&
          rowsText.some((t,) => t.includes(memoryId,) && t.includes("Modified",))
        )
      ) {
        await Bun.sleep(100,);
        rowsText = await rowsLocator.allInnerTexts();
      }

      expect(rowsText.some((t,) => t.includes(memoryId,) && t.includes("Pinned",)),).toBe(true,);
      expect(rowsText.some((t,) => t.includes(memoryId,) && t.includes("Modified",)),).toBe(true,);

      await page.locator("[data-testid='memory-audit-filter-pin']",).click();
      const filterStart = Date.now();
      rowsText = await rowsLocator.allInnerTexts();
      while (
        Date.now() - filterStart < 15_000 &&
        !(
          rowsText.length > 0 &&
          rowsText.every((t,) => t.includes("Pinned",)) &&
          rowsText.some((t,) => t.includes(memoryId,))
        )
      ) {
        await Bun.sleep(100,);
        rowsText = await rowsLocator.allInnerTexts();
      }

      expect(rowsText.length,).toBeGreaterThan(0,);
      expect(rowsText.every((t,) => t.includes("Pinned",)),).toBe(true,);
      expect(rowsText.some((t,) => t.includes("Modified",)),).toBe(false,);
      expect(rowsText.some((t,) => t.includes(memoryId,)),).toBe(true,);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);
});
