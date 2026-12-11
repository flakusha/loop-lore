// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser E2E: Chat Send Round-trip + Encryption Flow
 *
 * Verifies the full chat message send path through the UI:
 *  - Plaintext: type → send → message renders after reload + persists in DB.
 *  - Encryption (SMK configured): client-side compress→encrypt before send,
 *    DB stores an encrypted payload, server decrypts on read so the UI
 *    renders plaintext.
 *
 * Uses the Alpine chatState() component state for web-first assertions
 * instead of fixed sleeps.
 */

import { ensureActorKey, getSmk, } from "@/crypto";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { type BrowserTestContext, createBrowserTest, } from "../../helpers/browser-server";
import { trackPageErrors, waitForAlpineReady, waitForAlpineState, } from "../../helpers/htmx-alpine";
import { SEED, seedAll, } from "../../helpers/seed";

const VALID_HEX_KEY = "b".repeat(64,); // 32 bytes = 256-bit SMK

/** Open chat view and select the seeded solo chat through the visible UI. */
async function openAndSelectChat(
  page: Awaited<ReturnType<BrowserTestContext["browser"]["newPage"]>>,
  url: string,
) {
  await page.goto(`${url}/views/chat`, { waitUntil: "domcontentloaded", timeout: 30_000, },);
  await page.locator("[data-testid='message-list']",).waitFor({ state: "attached", timeout: 30_000, },);
  await waitForAlpineReady(page,);
  await page.locator("[data-testid='toggle-chat-list']",).click();
  const chatLink = page.locator("#chat-list .nav-item",).filter({ hasText: SEED.soloChat.name, },).first();
  await chatLink.waitFor({ state: "visible", timeout: 15_000, },);
  await chatLink.click();
  await waitForAlpineState(
    page,
    "[x-data='chatState()']",
    (state,) => state.activeChat === SEED.soloChat.id,
    10_000,
  );

  // `activeChat` is assigned before chat participants load, so the send gate
  // can still be closed here. Under load a plain click then times out on the
  // disabled button (sendBlockedReason === "no_active_chat").
  await waitForAlpineState(
    page,
    "[x-data='chatState()']",
    (state,) => state.sendBlockedReason === null,
    10_000,
  );

  await page.locator("[data-testid='send-button']:not([disabled])",).waitFor({ timeout: 15_000, },);
}

describe("Chat send round-trip (plaintext)", () => {
  let ctx: BrowserTestContext;

  beforeAll(async () => {
    ctx = await createBrowserTest();
    await seedAll(ctx.db,);
  }, 90_000,);

  afterAll(async () => {
    await ctx?.close();
  },);

  test("sends a message that renders and persists in DB", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, {
      allowlist: [/404 \(Not Found\)/, /401 \(Unauthorized\)/, /Failed to load resource/,],
    },);

    try {
      await openAndSelectChat(page, ctx.url,);

      const sent = `round-trip-${Date.now()}`;
      await page.fill("[data-testid='message-input']", sent,);
      await page.click("[data-testid='send-button']",);

      // Message appears in the DOM after send + loadMessages().
      await page.locator("#message-list",).getByText(sent,).waitFor({ timeout: 30_000, },);

      // Persisted in DB as plaintext (no key_id).
      const row = await ctx.db
        .selectFrom("messages",)
        .select(["content", "key_id", "chat_id",],)
        .where("chat_id", "=", SEED.soloChat.id,)
        .where("content", "=", sent,)
        .executeTakeFirst();

      expect(row,).not.toBeNull();
      expect(row!.key_id,).toBeNull();
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  test("does not send empty messages", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, {
      allowlist: [/404 \(Not Found\)/, /401 \(Unauthorized\)/, /Failed to load resource/,],
    },);

    try {
      await openAndSelectChat(page, ctx.url,);

      const before = await ctx.db
        .selectFrom("messages",)
        .select(ctx.db.fn.countAll().as("count",),)
        .where("chat_id", "=", SEED.soloChat.id,)
        .executeTakeFirstOrThrow();

      await page.click("[data-testid='send-button']",);
      // Wait for the Alpine state to reflect no new message (input was empty).
      // Web-first: poll the messages count via Alpine until it stabilises.
      await waitForAlpineState(
        page,
        "[x-data='chatState()']",
        (state,) => (state.messages as unknown[]).length === Number(before.count,),
        10_000,
      );

      const after = await ctx.db
        .selectFrom("messages",)
        .select(ctx.db.fn.countAll().as("count",),)
        .where("chat_id", "=", SEED.soloChat.id,)
        .executeTakeFirstOrThrow();

      expect(Number(after.count,),).toBe(Number(before.count,),);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);
});

describe("Chat encryption flow (SMK configured)", () => {
  let ctx: BrowserTestContext;

  beforeAll(async () => {
    ctx = await createBrowserTest({
      encryption: {
        required: false,
        compressThreshold: 128,
        compressAlgorithm: "gzip",
        keyRotationDays: 0,
        anonymous: false,
        serverEncryptionKey: VALID_HEX_KEY,
      },
    },);

    await seedAll(ctx.db,);

    // The seeded solo chat is public-tier with no actor keys. Encryption
    // requires: (1) a standard-tier chat, (2) an actor key for the solo
    // user so deriveChatKeyForChat doesn't throw "no participant keys".
    const smk = getSmk();
    expect(smk,).not.toBeNull();
    await ensureActorKey({ database: ctx.db, actorId: SEED.solo.id, smk: smk!, },);
    await ctx.db
      .updateTable("chats",)
      .set({ encryption_level: "standard", },)
      .where("id", "=", SEED.soloChat.id,)
      .execute();
  }, 90_000,);

  afterAll(async () => {
    await ctx?.close();
  },);

  test("sends client-encrypted content; server decrypts for display", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, {
      allowlist: [/404 \(Not Found\)/, /401 \(Unauthorized\)/, /Failed to load resource/,],
    },);

    try {
      await openAndSelectChat(page, ctx.url,);

      // Chat key must be loaded into the Alpine chat-keys component.
      await waitForAlpineState(
        page,
        "[x-data='chatState()']",
        (state,) => state.activeChat === SEED.soloChat.id && state._encryptionEnabled === true && !!state._chatKey,
        10_000,
      );

      const secret = `encrypted-secret-${Date.now()}`;
      await page.fill("[data-testid='message-input']", secret,);
      await page.click("[data-testid='send-button']",);

      // UI renders plaintext (server decrypts on read).
      await page.locator("#message-list",).getByText(secret,).waitFor({ timeout: 30_000, },);

      // DB stores an encrypted payload, not the plaintext. content_type='text'
      // skips job_status journal rows appended alongside the send.
      const row = await ctx.db
        .selectFrom("messages",)
        .select(["content", "key_id", "chat_id",],)
        .where("chat_id", "=", SEED.soloChat.id,)
        .where("content_type", "=", "text",)
        .orderBy("created_at", "desc",)
        .executeTakeFirst();

      expect(row,).not.toBeNull();
      expect(row!.content,).not.toContain(secret,);
      expect(row!.key_id,).not.toBeNull();
      // Payload shape: { enc, nonce, algo, comp, keyId } JSON.
      expect(row!.content,).toMatch(/^\{"enc":/,);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);
});
