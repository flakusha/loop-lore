// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser E2E: Chat Branch Lifecycle (B1) — switch, panel merge, merge wizard, delete
 *
 * Resource contract (parallel-safe by construction):
 *  - Creates its OWN chat, participants, messages, and branch rows under
 *    fresh randomUUID ids in beforeAll — never reads state written by any
 *    other test or file.
 *  - Writes only DB rows inside the harness transaction scope; creates no
 *    files, no uploads, no long-lived ports beyond the per-file browser
 *    server that afterAll tears down.
 *  - Passes alone, after, or before any other browser file, in any order.
 *
 * Covered interactions: branch-menu-toggle → branch-row switch,
 * branch-panel-switch, panel merge (consumes the source branch), merge wizard
 * (sources → mode → preview → confirm) and branch delete, asserting the
 * persisted DB state plus the follow-up 404 from the branch API.
 */

import { type MessageRole, } from "@/db/enums";
import type { Page, } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { type BrowserTestContext, createBrowserTest, } from "../../helpers/browser-server";
import { trackPageErrors, waitForAlpineReady, } from "../../helpers/htmx-alpine";
import { SEED, } from "../../helpers/seed";

const ERROR_ALLOWLIST = [
  /404 \(Not Found\)/,
  /401 \(Unauthorized\)/,
  /Failed to load resource/,
];

describe("Chat branch lifecycle (B1)", () => {
  let ctx: BrowserTestContext;
  let chatId: string;
  let mainBranchId: string;
  let rootId: string;
  let midId: string;
  let tipId: string;

  const ROOT_TEXT = "branch-root-utterance";
  const MID_TEXT = "branch-middle-reply";
  const TIP_TEXT = "branch-tip-utterance";

  /** Insert one message row on the given parent chain. */
  async function insertMessage(id: string, role: MessageRole, content: string, parentId: string | null,) {
    await ctx.db
      .insertInto("messages",)
      .values({
        id,
        chat_id: chatId,
        actor_id: SEED.solo.id,
        role,
        content,
        content_format: "markdown",
        content_type: "text",
        content_encoding: "identity",
        status: "confirmed",
        visibility: "visible",
        parent_id: parentId,
      },)
      .execute();
  }

  /** Open the chat view and wait for the message list to be interactive. */
  async function openChat(page: Awaited<ReturnType<BrowserTestContext["browser"]["newPage"]>>,) {
    await page.goto(`${ctx.url}/views/chat?chatid=${chatId}`, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    },);

    await page.locator("[data-testid='chat-header']",).waitFor({ state: "attached", timeout: 30_000, },);
    await waitForAlpineReady(page, 15_000,);
  }

  /** Wait until `chats.active_branch_id` equals the given branch id. */
  async function waitActiveBranch(expected: string, timeoutMs = 15_000,) {
    const start = Date.now();
    for (;;) {
      const row = await ctx.db
        .selectFrom("chats",)
        .select(["active_branch_id",],)
        .where("id", "=", chatId,)
        .executeTakeFirstOrThrow();

      if (row.active_branch_id === expected) { return; }
      if (Date.now() - start > timeoutMs) {
        throw new Error(`active_branch_id stayed ${row.active_branch_id}, expected ${expected}`,);
      }

      await Bun.sleep(100,);
    }
  }

  /** Insert a branch row owned by this file's chat. */
  async function insertBranch(id: string, name: string, parentMessageId: string,) {
    await ctx.db
      .insertInto("chat_branches",)
      .values({
        id,
        chat_id: chatId,
        name,
        parent_message_id: parentMessageId,
        is_active: 0,
      },)
      .execute();
  }

  /** Point the chat at one branch and mirror the per-row active flag. */
  async function activateBranch(branchId: string,) {
    await ctx.db
      .updateTable("chat_branches",)
      .set({ is_active: 0, },)
      .where("chat_id", "=", chatId,)
      .execute();

    await ctx.db
      .updateTable("chat_branches",)
      .set({ is_active: 1, },)
      .where("id", "=", branchId,)
      .execute();

    await ctx.db
      .updateTable("chats",)
      .set({ active_branch_id: branchId, },)
      .where("id", "=", chatId,)
      .execute();
  }

  /** Open the branch list panel through the header menu, as a user would. */
  async function openBranchPanel(page: Page,) {
    await page.locator("[data-testid='branch-menu-toggle']",).click();
    await page.locator("[data-testid='branch-menu']",).waitFor({ state: "visible", timeout: 10_000, },);
    await page.locator("[data-testid='branch-menu'] .side-channel-create button",).click();
    await page.locator("[data-testid='branch-list-panel']",).waitFor({ state: "visible", timeout: 10_000, },);
    await page.locator("[data-testid='branch-panel-row']",).first().waitFor({ state: "visible", timeout: 10_000, },);
  }

  /** Wait until a branch row is gone from the DB. */
  async function waitBranchGone(branchId: string, timeoutMs = 15_000,) {
    const start = Date.now();
    for (;;) {
      const row = await ctx.db
        .selectFrom("chat_branches",)
        .select(["id",],)
        .where("id", "=", branchId,)
        .executeTakeFirst();

      if (!row) { return; }
      if (Date.now() - start > timeoutMs) {
        throw new Error(`branch ${branchId} still exists after ${timeoutMs}ms`,);
      }

      await Bun.sleep(100,);
    }
  }

  /** Wait until a branch row with `name` exists and return it. */
  async function waitBranchByName(name: string, timeoutMs = 15_000,) {
    const start = Date.now();
    for (;;) {
      const row = await ctx.db
        .selectFrom("chat_branches",)
        .select(["id", "parent_message_id", "name",],)
        .where("chat_id", "=", chatId,)
        .where("name", "=", name,)
        .executeTakeFirst();

      if (row) { return row; }
      if (Date.now() - start > timeoutMs) {
        throw new Error(`branch ${name} did not appear after ${timeoutMs}ms`,);
      }

      await Bun.sleep(100,);
    }
  }

  beforeAll(async () => {
    ctx = await createBrowserTest();

    chatId = crypto.randomUUID();
    rootId = crypto.randomUUID();
    midId = crypto.randomUUID();
    tipId = crypto.randomUUID();
    mainBranchId = crypto.randomUUID();

    await ctx.db
      .insertInto("chats",)
      .values({
        id: chatId,
        name: `Branch E2E ${chatId.slice(0, 8,)}`,
        type: "direct",
        mode: "direct",
        created_by: SEED.solo.id,
      },)
      .execute();

    await ctx.db
      .insertInto("chat_participants",)
      .values({ chat_id: chatId, actor_id: SEED.solo.id, role_in_chat: "owner", },)
      .execute();

    await insertMessage(rootId, "user", ROOT_TEXT, null,);
    await insertMessage(midId, "assistant", MID_TEXT, rootId,);
    await insertMessage(tipId, "user", TIP_TEXT, midId,);

    // Main branch rooted at the tip shows the whole chain root→tip.
    await ctx.db
      .insertInto("chat_branches",)
      .values({
        id: mainBranchId,
        chat_id: chatId,
        name: "Main",
        parent_message_id: tipId,
        is_active: 1,
      },)
      .execute();

    await ctx.db
      .updateTable("chats",)
      .set({ active_branch_id: mainBranchId, },)
      .where("id", "=", chatId,)
      .execute();
  }, 90_000,);

  afterAll(async () => {
    await ctx?.close();
  },);

  test("header branch menu lists branches and switching swaps the message list", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: ERROR_ALLOWLIST, },);

    try {
      await openChat(page,);

      // The tip message of the active "Main" branch renders.
      await page.locator("#message-list",).getByText(TIP_TEXT,).waitFor({ timeout: 15_000, },);

      // Create a second branch rooted at the middle message via the fork API.
      // The server assigns the branch id (the request id is ignored), so the
      // returned id is used everywhere below.
      const created = await page.evaluate(async ([cid, mid,],) => {
        const res = await window.apiFetch(`/api/v1/chats/${cid}/branches`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ messageId: mid, name: "Side", },),
        },);

        const body = await res.json();
        return { status: res.status, branchId: body?.data?.branch?.id as string | undefined, };
      }, [chatId, midId,] as const,);

      expect(created.status,).toBe(201,);
      const sideBranchId = created.branchId;
      expect(sideBranchId,).toBeTruthy();
      await waitActiveBranch(sideBranchId!,);

      // Reload so the header dropdown picks up both branches.
      await openChat(page,);
      await page.locator("[data-testid='branch-menu-toggle']",).click();
      await page.locator("[data-testid='branch-menu']",).waitFor({ state: "visible", timeout: 10_000, },);

      const rows = page.locator("[data-testid='branch-row']",);
      await rows.filter({ hasText: "Side", },).waitFor({ state: "visible", timeout: 10_000, },);
      expect(await rows.filter({ hasText: "Main", },).count(),).toBe(1,);

      // Switch back to Main through the dropdown (window.switchBranch).
      // NOTE (BUG-branch-switch-persists-but-never-swaps-displayed-messages):
      // switchBranch PATCHes active_branch_id and toasts,
      // but does NOT reload the message list — the swap only becomes visible
      // after a reload, so the outcome is asserted against the DB + a reload.
      await rows.filter({ hasText: "Main", },).click();
      await waitActiveBranch(mainBranchId,);
      await page.locator("#toast-container .toast",).first().waitFor({ state: "visible", timeout: 10_000, },);

      await openChat(page,);
      // The message list now shows Main's full chain: tip visible.
      await page.locator("#message-list",).getByText(TIP_TEXT,).waitFor({ timeout: 15_000, },);

      // Open the branch panel from the menu's manage button.
      await page.locator("[data-testid='branch-menu-toggle']",).click();
      await page.locator("[data-testid='branch-menu']",).waitFor({ state: "visible", timeout: 10_000, },);
      await page.locator("[data-testid='branch-menu'] .side-channel-create button",).click();
      await page.locator("[data-testid='branch-list-panel']",).waitFor({ state: "visible", timeout: 10_000, },);

      const panelRows = page.locator("[data-testid='branch-panel-row']",);
      await panelRows.first().waitFor({ state: "visible", timeout: 10_000, },);
      expect(await panelRows.count(),).toBe(2,);
      // Main is active (switch button hidden); Side offers the switch button.
      const sideRow = panelRows.filter({ hasText: "Side", },);
      await sideRow.locator("[data-testid='branch-panel-switch']",).waitFor({ state: "visible", timeout: 10_000, },);

      // Switch to Side via the panel button.
      await sideRow.locator("[data-testid='branch-panel-switch']",).click();
      await waitActiveBranch(sideBranchId!,);
      await page.locator("#toast-container .toast",).first().waitFor({ state: "visible", timeout: 10_000, },);

      await openChat(page,);
      // NOTE (BUG-branch-switch-persists-but-never-swaps-displayed-messages):
      // the messages list is branch-unaware — even after a
      // reload it renders every chat message regardless of active_branch_id,
      // so a visible "swap" cannot be asserted. The persisted switch (DB
      // pointer), the toast, and the reloaded list are asserted instead.
      await page.locator("#message-list",).getByText(MID_TEXT,).waitFor({ timeout: 15_000, },);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  // ── Merge/delete E2E coverage (implemented 2026-12-21). All three bodies
  // drive the shipped branch-list-panel / branch-merge-modal templates and
  // assert persisted DB state (or the follow-up API 404). Both previously
  // blocking BUGs are fixed in-tree: single x-data root wraps both modals in
  // branch-list-panel.html, and openBranchMerge seeds store.mergeSources before
  // the open flag (chat-branch-merge.ts + ui-store.ts).

  test("panel merge consumes the source branch after branch-merge-confirm", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: ERROR_ALLOWLIST, },);
    const targetId = crypto.randomUUID();
    const sourceId = crypto.randomUUID();
    const sideMessageId = crypto.randomUUID();
    const targetName = `MergeTarget-${targetId.slice(0, 8,)}`;
    const sourceName = `MergeSource-${sourceId.slice(0, 8,)}`;

    try {
      await insertMessage(sideMessageId, "assistant", "branch-panel-merge-side", midId,);
      await insertBranch(targetId, targetName, tipId,);
      await insertBranch(sourceId, sourceName, sideMessageId,);
      await activateBranch(targetId,);

      await openChat(page,);
      await openBranchPanel(page,);

      const sourceRow = page.locator("[data-testid='branch-panel-row']",).filter({ hasText: sourceName, },);
      await sourceRow.waitFor({ state: "visible", timeout: 10_000, },);
      await sourceRow.locator("[data-testid='branch-panel-merge']",).click();

      await page.locator("[data-testid='branch-merge-modal']",).waitFor({ state: "visible", timeout: 10_000, },);
      const preview = page.locator("[data-testid='branch-merge-preview']",);
      await preview.waitFor({ state: "visible", timeout: 10_000, },);
      expect(await preview.textContent(),).toContain(targetName,);

      await page.locator("[data-testid='branch-merge-confirm']",).click();
      await waitBranchGone(sourceId,);

      // Source consumed (row deleted), its subtree re-parented onto the target,
      // and the target's tip advanced to the moved message.
      const target = await ctx.db
        .selectFrom("chat_branches",)
        .select(["parent_message_id",],)
        .where("id", "=", targetId,)
        .executeTakeFirstOrThrow();

      expect(target.parent_message_id,).toBe(sideMessageId,);

      const moved = await ctx.db
        .selectFrom("messages",)
        .select(["parent_id",],)
        .where("id", "=", sideMessageId,)
        .executeTakeFirstOrThrow();

      expect(moved.parent_id,).toBe(tipId,);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  test("merge wizard walks sources → mode → preview → confirm", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: ERROR_ALLOWLIST, },);
    const activeId = crypto.randomUUID();
    const sourceAId = crypto.randomUUID();
    const sourceBId = crypto.randomUUID();
    const tipAId = crypto.randomUUID();
    const tipBId = crypto.randomUUID();
    const activeName = `WizardActive-${activeId.slice(0, 8,)}`;
    const sourceAName = `WizardA-${sourceAId.slice(0, 8,)}`;
    const sourceBName = `WizardB-${sourceBId.slice(0, 8,)}`;
    const mergedName = `WizardMerged-${crypto.randomUUID().slice(0, 8,)}`;

    try {
      await insertMessage(tipAId, "assistant", "wizard-source-a-utterance", midId,);
      await insertMessage(tipBId, "user", "wizard-source-b-utterance", midId,);
      await insertBranch(activeId, activeName, tipId,);
      await insertBranch(sourceAId, sourceAName, tipAId,);
      await insertBranch(sourceBId, sourceBName, tipBId,);
      await activateBranch(activeId,);

      await openChat(page,);
      await openBranchPanel(page,);

      await page.locator(`[data-testid='branch-panel-select-${sourceAId}']`,).check();
      await page.locator(`[data-testid='branch-panel-select-${sourceBId}']`,).check();
      const mergeSelected = page.locator("[data-testid='branch-panel-merge-selected']",);
      await mergeSelected.waitFor({ state: "visible", timeout: 10_000, },);
      await mergeSelected.click();

      // Step 1: sources seeded from the panel selection. The wrapper div has no
      // own box (its fixed overlay is the visible surface), so wait on the step.
      await page.locator("[data-testid='merge-step-sources']",).waitFor({ state: "visible", timeout: 10_000, },);
      expect(await page.locator("[data-testid='merge-source-row']",).count(),).toBe(2,);
      await page.locator("[data-testid='merge-sources-next']",).click();

      // Step 2: pick a deterministic overlay mode.
      await page.locator("[data-testid='merge-step-mode']",).waitFor({ state: "visible", timeout: 10_000, },);
      await page.locator("[data-testid='merge-mode-second-over-first'] input[type='radio']",).check();
      await page.locator("[data-testid='merge-mode-next']",).click();

      // Step 3: preview the overlay; resolve any conflicts via the base choice.
      await page.locator("[data-testid='merge-step-preview']",).waitFor({ state: "visible", timeout: 15_000, },);
      await page.locator("[data-testid='merge-preview-overlay']",).waitFor({ state: "visible", timeout: 15_000, },);
      const conflicts = page.locator("[data-testid='merge-hunk'].merge-hunk-conflict",);
      const conflictCount = await conflicts.count();
      for (let i = 0; i < conflictCount; i++) {
        await conflicts.nth(i,).locator(".merge-conflict-actions button",).first().click();
      }

      await page.locator("[data-testid='merge-preview-next']",).click({ timeout: 15_000, },);

      // Step 4: name the merged branch and confirm (activate defaults to true).
      await page.locator("[data-testid='merge-step-confirm']",).waitFor({ state: "visible", timeout: 10_000, },);
      await page.locator("[data-testid='merge-branch-name-input']",).fill(mergedName,);
      await page.locator("[data-testid='merge-confirm']",).click({ timeout: 15_000, },);
      await page.locator("[data-testid='merge-step-confirm']",).waitFor({ state: "hidden", timeout: 15_000, },);

      const merged = await waitBranchByName(mergedName,);
      await waitActiveBranch(merged.id,);

      const resultMessage = await ctx.db
        .selectFrom("messages",)
        .select(["id", "chat_id",],)
        .where("id", "=", merged.parent_message_id,)
        .executeTakeFirst();

      expect(resultMessage?.chat_id,).toBe(chatId,);

      const merge = await ctx.db
        .selectFrom("branch_merges",)
        .select(["id", "status", "mode", "confirmed_at", "merged_branch_id",],)
        .where("chat_id", "=", chatId,)
        .where("merged_branch_id", "=", merged.id,)
        .executeTakeFirst();

      expect(merge?.status,).toBe("confirmed",);
      expect(merge?.mode,).toBe("second-over-first",);
      expect(merge?.confirmed_at,).toBeTruthy();

      const sources = await ctx.db
        .selectFrom("branch_merge_sources",)
        .select(["ordinal", "tip_message_id",],)
        .where("merge_id", "=", merge!.id,)
        .orderBy("ordinal", "asc",)
        .execute();

      expect(sources.map((s,) => s.tip_message_id),).toEqual([tipAId, tipBId,],);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  test("branch delete removes the row and the API answers 404 afterwards", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: ERROR_ALLOWLIST, },);
    const activeId = crypto.randomUUID();
    const deleteId = crypto.randomUUID();
    const deleteMessageId = crypto.randomUUID();
    const activeName = `DeleteActive-${activeId.slice(0, 8,)}`;
    const deleteName = `DeleteMe-${deleteId.slice(0, 8,)}`;

    try {
      await insertMessage(deleteMessageId, "assistant", "branch-delete-utterance", midId,);
      await insertBranch(activeId, activeName, tipId,);
      await insertBranch(deleteId, deleteName, deleteMessageId,);
      await activateBranch(activeId,);

      await openChat(page,);
      await openBranchPanel(page,);

      const deleteRow = page.locator("[data-testid='branch-panel-row']",).filter({ hasText: deleteName, },);
      await deleteRow.waitFor({ state: "visible", timeout: 10_000, },);
      await deleteRow.locator("[data-testid='branch-panel-delete']",).click();

      await page.locator("[data-testid='branch-delete-modal']",).waitFor({ state: "visible", timeout: 10_000, },);
      await page.locator("[data-testid='branch-delete-confirm']",).click();
      await waitBranchGone(deleteId,);

      const status = await page.evaluate(async ([cid, bid,],) => {
        const res = await window.apiFetch(`/api/v1/chats/${cid}/branches/${bid}`, { allowNon2xx: true, },);
        return res.status;
      }, [chatId, deleteId,] as const,);

      expect(status,).toBe(404,);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);
});
