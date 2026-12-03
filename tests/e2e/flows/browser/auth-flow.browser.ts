// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser E2E: Auth Flow
 *
 * Tests login form, demo mode login, and auth-dependent rendering.
 * Each test creates its own page for isolation.
 */

import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { type BrowserTestContext, createBrowserTest, } from "../../helpers/browser-server";
import { AUTH_NOISE_ALLOWLIST, trackPageErrors, waitForDomState, } from "../../helpers/htmx-alpine";
import { seedUsers, } from "../../helpers/seed";

describe("Auth browser E2E", () => {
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
    await page.waitForSelector("[data-testid='login-submit']", { timeout: 10_000, },);
  }

  describe("Login form", () => {
    test("renders username, password, submit", async () => {
      const page = await ctx.openPage();
      const errors = trackPageErrors(page, { allowlist: AUTH_NOISE_ALLOWLIST, },);
      try {
        await gotoLogin(page,);
        expect(await page.isVisible("[data-testid='username-input']",),).toBe(true,);
        expect(await page.isVisible("[data-testid='password-input']",),).toBe(true,);
        expect(await page.isVisible("[data-testid='login-submit']",),).toBe(true,);
      } finally {
        errors.assert();
        errors.detach();
        await page.close();
      }
    }, 60_000,);

    test("demo login link present", async () => {
      const page = await ctx.openPage();
      const errors = trackPageErrors(page, { allowlist: AUTH_NOISE_ALLOWLIST, },);
      try {
        await gotoLogin(page,);
        expect(await page.isVisible("[data-testid='demo-login']",),).toBe(true,);
        expect(await page.locator("[data-testid='demo-login']",).getAttribute("hx-post",),).toBe("/api/v1/demo-login",);
      } finally {
        errors.assert();
        errors.detach();
        await page.close();
      }
    }, 60_000,);

    test("signup link present", async () => {
      const page = await ctx.openPage();
      const errors = trackPageErrors(page, { allowlist: AUTH_NOISE_ALLOWLIST, },);
      try {
        await gotoLogin(page,);
        expect(await page.isVisible("[data-testid='signup-link']",),).toBe(true,);
      } finally {
        errors.assert();
        errors.detach();
        await page.close();
      }
    }, 60_000,);
  });

  describe("Login validation", () => {
    test("submits login form with htmx", async () => {
      const page = await ctx.openPage();
      const errors = trackPageErrors(page, { allowlist: AUTH_NOISE_ALLOWLIST, },);
      try {
        await gotoLogin(page,);
        await page.fill("[data-testid='username-input']", "wronguser",);
        await page.fill("[data-testid='password-input']", "wrongpass",);
        // Arm the waiter BEFORE the click. Attaching it after page.click()
        // races the htmx POST: once the response lands there is no longer
        // anything to wait for, and the wait can only burn its full timeout.
        const response = page.waitForResponse(
          (res,) => res.url().includes("/api/v1/auth/login",) && res.request().method() === "POST",
          { timeout: 30_000, },
        );

        await page.click("[data-testid='login-submit']",);
        await response;
        // The POST response can land before htmx swaps the error text in;
        // poll the DOM instead of reading innerHTML immediately.
        await waitForDomState(page, () => {
          const error = document.querySelector("[data-testid='login-error']",);
          return (error?.innerHTML.length ?? 0) > 0;
        },);

        // The error element should have received a swap (innerHTML changed).
        const innerHtml = await page.locator("[data-testid='login-error']",).innerHTML();
        expect(innerHtml.length,).toBeGreaterThan(0,);
      } finally {
        errors.assert();
        errors.detach();
        await page.close();
      }
    }, 60_000,);
  });
});
