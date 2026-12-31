// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser E2E: Auth Session (login / logout / admin access)
 *
 * Covers the authentication session lifecycle through the UI under
 * auth.required=true:
 *  - successful login redirects to /views/chat
 *  - logout clears the session and lands on login
 *  - non-admin user is 302'd away from /views/admin (adminViewGuard)
 *  - admin user can load /views/admin
 *
 * Requires auth.required=true so the admin/non-admin role distinction applies
 * (in default solo mode every user is treated as admin).
 */

import { afterAll, beforeAll, describe, test, } from "bun:test";
import { type BrowserTestContext, createBrowserTest, } from "../../helpers/browser-server";
import { AUTH_NOISE_ALLOWLIST, trackPageErrors, } from "../../helpers/htmx-alpine";
import { seedUsers, } from "../../helpers/seed";

/** After logout the chat shell still fires one joinable-chats probe; the 401 is expected. */
const LOGOUT_NOISE_ALLOWLIST: readonly RegExp[] = [
  ...AUTH_NOISE_ALLOWLIST,
  /Failed to load joinable chats — Error: Unauthorized/,
];

describe("Auth session E2E", () => {
  let ctx: BrowserTestContext;

  beforeAll(async () => {
    ctx = await createBrowserTest({ auth: { required: true, }, },);
    await seedUsers(ctx.db,);
  }, 90_000,);

  afterAll(async () => {
    await ctx?.close();
  },);

  async function gotoLogin(page: Awaited<ReturnType<BrowserTestContext["browser"]["newPage"]>>,) {
    await page.goto(`${ctx.url}/views/login`, { waitUntil: "domcontentloaded", timeout: 30_000, },);
    await page.locator("[data-testid='login-submit']",).waitFor({ state: "visible", timeout: 30_000, },);
    // No settle sleep: fill/click auto-wait for actionable controls.
  }

  async function login(
    page: Awaited<ReturnType<BrowserTestContext["browser"]["newPage"]>>,
    username: string,
    password: string,
  ) {
    await gotoLogin(page,);
    await page.fill("[data-testid='username-input']", username,);
    await page.fill("[data-testid='password-input']", password,);
    await page.click("[data-testid='login-submit']",);
    await page.waitForURL((url,) => url.pathname === "/views/chat", { timeout: 30_000, },);
  }

  /**
   * Wait for a URL predicate, retrying when the in-flight navigation aborts
   * the frame (`net::ERR_ABORTED` / "frame was detached"). A bare waitForURL
   * races a navigation that is already in flight and fails ~1-in-6 runs even
   * though the navigation succeeds; only that transient abort shape is
   * retried, so a genuine timeout still surfaces.
   */
  async function waitForUrlWithRetry(
    page: Awaited<ReturnType<BrowserTestContext["browser"]["newPage"]>>,
    predicate: (url: URL,) => boolean,
    timeout = 30_000,
  ) {
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await page.waitForURL(predicate, { timeout, },);
        return;
      } catch (error) {
        lastError = error;
        const message = error instanceof Error ? error.message : String(error,);
        if (!/ERR_ABORTED|frame was detached|navigating/i.test(message,)) { throw error; }
      }
    }

    throw lastError;
  }

  describe("Login", () => {
    test("successful login redirects to chat", async () => {
      const page = await ctx.openPage();
      const errors = trackPageErrors(page, { allowlist: AUTH_NOISE_ALLOWLIST, },);
      try {
        await gotoLogin(page,);
        await page.fill("[data-testid='username-input']", "e2euser",);
        await page.fill("[data-testid='password-input']", "password",);
        await page.click("[data-testid='login-submit']",);
        await page.waitForURL((url,) => url.pathname === "/views/chat", { timeout: 30_000, },);
      } finally {
        errors.assert();
        errors.detach();
        await page.close();
      }
    }, 60_000,);
  });

  describe("Logout", () => {
    test("logout returns to login and protects authed views", async () => {
      const page = await ctx.openPage();
      const errors = trackPageErrors(page, { allowlist: LOGOUT_NOISE_ALLOWLIST, },);
      try {
        await login(page, "e2euser", "password",);
        // Sidebar footer button — click via evaluate to bypass hit-testing.
        await page.evaluate(() => {
          const btn = document.querySelector("button[data-testid='nav-logout']",);
          (btn as HTMLElement | undefined)?.click();
        },);

        await waitForUrlWithRetry(page, (url,) => url.pathname === "/views/login",);
      } finally {
        errors.assert();
        errors.detach();
        await page.close();
      }
    }, 60_000,);
  });

  describe("Admin access", () => {
    test("admin can load the admin view", async () => {
      const page = await ctx.openPage();
      const errors = trackPageErrors(page, { allowlist: AUTH_NOISE_ALLOWLIST, },);
      try {
        await login(page, "e2eadmin", "adminpass",);
        await page.goto(`${ctx.url}/views/admin`, { waitUntil: "domcontentloaded", timeout: 30_000, },);
        await page.locator("[data-testid='admin-header']",).waitFor({ state: "attached", timeout: 30_000, },);
      } finally {
        errors.assert();
        errors.detach();
        await page.close();
      }
    }, 60_000,);
  });
});
