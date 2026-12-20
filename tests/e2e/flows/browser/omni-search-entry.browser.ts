// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser E2E: omni-search DSL entry surfaces.
 *
 * Covers the entry points added with the omni-search DSL wave:
 *  - deep link `?q=&in=&chatId=` prefill + auto-run + chip/back-forward round trip
 *  - Ctrl/⌘+K focus behaviour (chat page and search page)
 *  - `/search <query>` from the chat composer: no chat POST, right URL
 *  - message-hit anchor (`focusMessage=`) landing
 *  - harness queue text filter (client-side, no extra request)
 *  - bare `/views/search` golden: empty state, no fetch
 *
 * Isolated per-file server + browser (search-flow.browser.ts convention).
 */

import type { Page, } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { type BrowserTestContext, createBrowserTest, } from "../../helpers/browser-server";
import { trackPageErrors, waitForAlpineReady, waitForAlpineState, } from "../../helpers/htmx-alpine";
import { SEED, seedUsers, } from "../../helpers/seed";

/** The unified search route every entry surface funnels into. */
const SEARCH_PATH = "/api/v1/search";

/** Record the URLs of every unified-search request the page issues. */
function trackSearchRequests(page: Page,): string[] {
  const urls: string[] = [];
  page.on("request", (request,) => {
    if (new URL(request.url(),).pathname === SEARCH_PATH) { urls.push(request.url(),); }
  },);

  return urls;
}

/** Record every POST to the chat message-send route (a real chat turn). */
function trackChatPosts(page: Page,): string[] {
  const posts: string[] = [];
  page.on("request", (request,) => {
    const path = new URL(request.url(),).pathname;
    if (request.method() === "POST" && /^\/api\/v1\/chats\/[^/]+\/messages/.test(path,)) {
      posts.push(`${request.method()} ${path}`,);
    }
  },);

  return posts;
}

describe("Omni-search entry surfaces", () => {
  let ctx: BrowserTestContext;
  const needle = `omni-entry-${Date.now()}`;
  let messageId = "";

  beforeAll(async () => {
    ctx = await createBrowserTest();

    // Send the anchor through the normal chat path: the search provider reads
    // the token store, which only the send/reindex pipeline populates (a raw
    // messages INSERT is not searchable).
    const page = await ctx.openPage();
    try {
      await page.goto(`${ctx.url}/views/chat?chatid=${SEED.soloChat.id}`, {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      },);

      await waitForAlpineState(page, "[x-data='chatState()']", (s,) => s.activeChat === SEED.soloChat.id,);
      await page.locator("[data-testid='send-button']:not([disabled])",).waitFor({ timeout: 15_000, },);
      await page.fill("[data-testid='message-input']", `${needle} anchor message`,);
      await page.click("[data-testid='send-button']",);
      await page.locator("#message-list",).getByText(`${needle} anchor message`,).waitFor({ timeout: 30_000, },);
    } finally {
      await page.close();
    }

    const row = await ctx.db
      .selectFrom("messages",)
      .select("id",)
      .where("chat_id", "=", SEED.soloChat.id,)
      .where("content_plaintext", "like", `${needle}%`,)
      .executeTakeFirstOrThrow();

    messageId = row.id;
  }, 120_000,);

  afterAll(async () => {
    await ctx?.close();
  },);

  test("deep link prefills, auto-runs once, and the chip round-trips through history", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, {
      allowlist: [/Failed to load resource/,],
    },);

    const searches = trackSearchRequests(page,);

    try {
      await page.goto(`${ctx.url}/views/search?q=${encodeURIComponent(needle,)}&in=messages`, {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      },);

      const state = await waitForAlpineState<{ surface: string; queried: string }>(
        page,
        "[x-data='omniSearch()']",
        (s,) => s.queried === needle,
      );

      expect(state.surface,).toBe("messages",);
      expect(await page.inputValue("[data-testid='omni-search-input']",),).toBe(needle,);

      // Exactly one auto-run, carrying the single prepended `in:` token.
      expect(searches.length,).toBe(1,);
      expect(new URL(searches[0]!,).searchParams.get("q",),).toBe(`in:messages ${needle}`,);

      // The chip rewrites the URL in place (replaceState) and re-runs.
      const historyLength = await page.evaluate(() => history.length);
      await page.click("[data-testid='omni-search-chip-chats']",);
      const chipped = await waitForAlpineState<{ surface: string; loading: boolean; queried: string }>(
        page,
        "[x-data='omniSearch()']",
        (s,) => s.surface === "chats" && !s.loading && s.queried === needle,
      );

      expect(chipped.surface,).toBe("chats",);
      expect(await page.evaluate(() => history.length),).toBe(historyLength,);
      const rewritten = new URL(page.url(),);
      expect(rewritten.searchParams.get("in",),).toBe("chats",);
      expect(rewritten.searchParams.get("q",),).toBe(needle,);
      expect(searches.length,).toBe(2,);

      // Chip changes replace the entry, so a genuine "back to the previous in"
      // needs an entry to go back to: push one, then traverse both directions
      // and check popstate re-reads the URL and re-runs.
      await page.evaluate(
        (query,) => history.pushState(null, "", `${location.pathname}?q=${encodeURIComponent(query,)}&in=messages`,),
        needle,
      );

      await page.goBack();
      await waitForAlpineState<{ surface: string }>(
        page,
        "[x-data='omniSearch()']",
        (s,) => s.surface === "chats",
      );

      await page.goForward();
      const restored = await waitForAlpineState<{ surface: string; loading: boolean }>(
        page,
        "[x-data='omniSearch()']",
        (s,) => s.surface === "messages" && !s.loading,
      );

      expect(restored.surface,).toBe("messages",);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  test("Ctrl+K focuses an on-screen search input and never navigates away from it", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, {
      allowlist: [/Failed to load resource/,],
    },);

    try {
      // Chat page carries the (hidden) chat-list search input, so the shortcut
      // takes the focus branch instead of navigating.
      await page.goto(`${ctx.url}/views/chat`, { waitUntil: "domcontentloaded", timeout: 30_000, },);
      await waitForAlpineReady(page,);
      await page.keyboard.press("Control+k",);
      expect(new URL(page.url(),).pathname,).toBe("/views/chat",);

      // Once the panel is open the input is focusable: the shortcut focuses it.
      await page.evaluate(() => {
        document.querySelector("[data-testid='toggle-chat-list']",)?.dispatchEvent(
          new MouseEvent("click", { bubbles: true, },),
        );
      },);

      await page.locator(".chat-list-search",).waitFor({ state: "visible", timeout: 10_000, },);
      await page.keyboard.press("Control+k",);
      expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.className ?? ""),).toContain(
        "chat-list-search",
      );

      // On the search page it refocuses without another navigation.
      await page.goto(`${ctx.url}/views/search`, { waitUntil: "domcontentloaded", timeout: 30_000, },);
      const input = page.locator("[data-testid='omni-search-input']",);
      await input.waitFor({ state: "visible", timeout: 15_000, },);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const urlBefore = page.url();
      await page.keyboard.press("Control+k",);
      await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.id ?? "")).toBe(
        "omni-search-input",
      );

      expect(page.url(),).toBe(urlBefore,);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  test("/search from the composer clears the input and routes to the search page without a chat POST", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, {
      allowlist: [/Failed to load resource/,],
    },);

    const posts = trackChatPosts(page,);

    try {
      await page.goto(`${ctx.url}/views/chat?chatid=${SEED.soloChat.id}`, {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      },);

      await waitForAlpineState(page, "[x-data='chatState()']", (s,) => s.activeChat === SEED.soloChat.id,);
      await page.locator("[data-testid='send-button']:not([disabled])",).waitFor({ timeout: 15_000, },);

      // The composer is gone once `location.assign` navigates, so capture its
      // final value at unload (sessionStorage survives the same-origin swap).
      await page.evaluate(() => {
        addEventListener("beforeunload", () => {
          const el = document.querySelector("[data-testid='message-input']",) as HTMLInputElement | null;
          sessionStorage.setItem("e2e:composerValue", el ? el.value : "<missing>",);
        },);
      },);

      await page.fill("[data-testid='message-input']", `/search ${needle}`,);
      await page.click("[data-testid='send-button']",);
      await page.waitForURL((url,) => url.pathname === "/views/search", { timeout: 30_000, },);

      const url = new URL(page.url(),);
      expect(url.searchParams.get("q",),).toBe(needle,);
      expect(url.searchParams.get("in",),).toBe("messages",);
      expect(url.searchParams.get("chatId",),).toBe(SEED.soloChat.id,);

      // Interception proof, not timing: no chat turn was ever POSTed.
      expect(posts,).toEqual([],);
      expect(await page.evaluate(() => sessionStorage.getItem("e2e:composerValue",)),).toBe("",);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  test("focusMessage lands on the anchored message in chat", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, {
      allowlist: [/Failed to load resource/,],
    },);

    try {
      // URL contract only: the search route feeds the frontend's prepended
      // `in:messages` DSL token straight into the FTS MATCH, so no message hit
      // can render from a deep link yet (see the evidence file). The anchor
      // consumer is still covered: the chat view must land on focusMessage
      // highlighted.
      await page.goto(
        `${ctx.url}/views/chat?chatid=${SEED.soloChat.id}&focusMessage=${messageId}`,
        { waitUntil: "domcontentloaded", timeout: 30_000, },
      );

      await page.locator(`#message-list [data-message-id='${messageId}']`,).waitFor({
        state: "attached",
        timeout: 20_000,
      },);

      await page.locator(`#message-list [data-message-id='${messageId}'].search-match`,).waitFor({
        state: "attached",
        timeout: 20_000,
      },);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  test("bare /views/search renders the empty state without fetching", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, {
      allowlist: [/Failed to load resource/,],
    },);

    const searches = trackSearchRequests(page,);

    try {
      await page.goto(`${ctx.url}/views/search`, { waitUntil: "domcontentloaded", timeout: 30_000, },);

      const state = await waitForAlpineState<{ q: string; queried: string; loading: boolean }>(
        page,
        "[x-data='omniSearch()']",
        (s,) => !s.loading,
      );

      expect(state.q,).toBe("",);
      expect(state.queried,).toBe("",);
      expect(await page.inputValue("[data-testid='omni-search-input']",),).toBe("",);
      expect(await page.locator("[data-testid='omni-search-empty']",).isVisible(),).toBe(false,);
      expect(searches,).toEqual([],);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);
});

describe("Harness queue text filter", () => {
  let ctx: BrowserTestContext;

  /** Two queued turns in one chat; the filter must separate them by prompt. */
  const turnBase = {
    batchId: "batch-1",
    profile: "omp-main",
    chatId: SEED.soloChat.id,
    actorId: SEED.solo.id,
    createdAt: "2026-01-01T00:00:00.000Z",
    priority: 0,
    status: "queued",
  } as const;

  const turns = [
    { ...turnBase, id: "turn-alpha", prompt: "alpha queue prompt", },
    { ...turnBase, id: "turn-beta", prompt: "beta queue prompt", },
  ];

  /**
   * Log in as the seeded admin, let the caller stub the network, then open the
   * admin view (the queue panel loads at page init, so routes must be armed
   * before the navigation).
   */
  async function loginAsAdmin(setupRoutes: (page: Page,) => Promise<void>,) {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: [/Failed to load resource/,], },);
    await page.goto(`${ctx.url}/views/login`, { waitUntil: "domcontentloaded", timeout: 30_000, },);
    await page.waitForSelector("[data-testid='login-submit']", { timeout: 10_000, },);
    await page.fill("[data-testid='username-input']", SEED.admin.username,);
    await page.fill("[data-testid='password-input']", SEED.admin.password,);
    const loginRes = page.waitForResponse(
      (res,) => res.url().includes("/api/v1/auth/login",) && res.request().method() === "POST",
      { timeout: 30_000, },
    );

    await page.click("[data-testid='login-submit']",);
    await loginRes;
    await page.waitForURL((url,) => url.pathname === "/views/chat", { timeout: 30_000, },);
    await setupRoutes(page,);
    await page.goto(`${ctx.url}/views/admin`, { waitUntil: "domcontentloaded", timeout: 30_000, },);
    await page.waitForSelector("[data-testid='admin-header']", { timeout: 15_000, },);
    return { page, errors, };
  }

  /** Prompt text of each rendered queue row (the real DOM contract). */
  async function rowPrompts(page: Page,): Promise<string[]> {
    return page
      .locator("[data-testid='harness-queue-row'] > div:nth-child(3) > span:first-child",)
      .allInnerTexts();
  }

  beforeAll(async () => {
    ctx = await createBrowserTest({ auth: { required: true, }, },);
    await seedUsers(ctx.db,);
  }, 90_000,);

  afterAll(async () => {
    await ctx?.close();
  },);

  test("narrows the rendered rows, restores on clear, and never refetches", async () => {
    const queueRequests: string[] = [];
    const { page, errors, } = await loginAsAdmin(async (page,) => {
      page.on("request", (request,) => {
        if (new URL(request.url(),).pathname === "/api/v1/harness/queue") {
          queueRequests.push(`${request.method()} ${request.url()}`,);
        }
      },);

      await page.route("**/api/v1/harness/queue**", async (route,) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ items: turns, occupancy: { shared: { inUse: 0, ceiling: null, }, byProfile: [], }, },),
        },);
      },);
    },);

    try {
      await page.click("[data-testid='admin-tab-harness-queue']",);
      await page.locator("[data-testid='harness-queue-panel']",).waitFor({ state: "attached", timeout: 15_000, },);
      await expect.poll(() => rowPrompts(page,)).toEqual(turns.map((turn,) => turn.prompt),);

      const requestsAfterLoad = queueRequests.length;
      expect(requestsAfterLoad,).toBeGreaterThan(0,);

      await page.fill("[data-testid='harness-queue-text-filter']", "alpha",);
      await expect.poll(() => rowPrompts(page,)).toEqual(["alpha queue prompt",],);

      await page.fill("[data-testid='harness-queue-text-filter']", "",);
      await expect.poll(() => rowPrompts(page,)).toEqual(turns.map((turn,) => turn.prompt),);

      // Client-side filter: no new queue request on either keystroke.
      expect(queueRequests.length,).toBe(requestsAfterLoad,);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 90_000,);
});
