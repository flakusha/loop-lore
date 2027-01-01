// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser E2E: phone-viewport verification (theme-4 AC4) + the outbox depth
 * badge (TASK-pwa-cached-shell-plus-send-queue open item).
 *
 *  - 375px and 360px viewports render the chat shell without horizontal
 *    overflow (<800px tiers + 44px coarse-pointer targets per AC4).
 *  - Going offline shows the connection banner; a send while offline takes
 *    the outbox fast-path (no POST), keeps the optimistic row queued and
 *    raises the badge count; reconnect drains FIFO and delivers the message.
 *  - The badge opens a pending list (snippet + enqueued time) where each
 *    entry can be discarded behind a confirm() dialog.
 *
 * Style-picker viewport-bounds assertion DEFERRED: the component lives on the
 * scripting-lite branch (d68abdb52), not on theme4-pwa-caps. Add one
 * follow-up spec after both branches land on dev (overlap/bounds logic is
 * already unit-tested there in chat-style-picker.test.ts).
 */

import type { Page, } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { type BrowserTestContext, createBrowserTest, } from "../../helpers/browser-server";
import { getAlpineData, trackPageErrors, waitForAlpineReady, waitForAlpineState, } from "../../helpers/htmx-alpine";
import { SEED, seedAll, } from "../../helpers/seed";

/** Offline-window noise: background pollers fail while emulation is offline. */
const OFFLINE_NOISE_ALLOWLIST = [
  /net::ERR_INTERNET_DISCONNECTED/,
  // nsfw-intimacy panel logs its own failed background fetch while offline.
  /Failed to load private space/,
] as const;

const SPEC_ALLOWLIST = [
  /404 \(Not Found\)/,
  /401 \(Unauthorized\)/,
  /Failed to load resource/,
  ...OFFLINE_NOISE_ALLOWLIST,
] as const;

/** Phone viewports under the 800px tier: iPhone-class + the 360px audit floor. */
const PHONE_VIEWPORTS = [
  { width: 375, height: 667, },
  { width: 360, height: 740, },
] as const;

/** Minimum WCAG 2.5.5 target size in CSS px (both axes). */
const MIN_TARGET_PX = 44;

/**
 * Interactive elements audited for target size. Mirrors the WCAG 2.5.5
 * pointer-target set the phone shell can expose.
 */
const INTERACTIVE_SELECTOR = "a, button, input, select, textarea, [role='button'], [onclick]";

interface TapTargetAudit {
  checked: number;
  /** Small targets that are deliberate, documented exceptions. */
  exceptions: string[];
  /** Small targets that violate the 44px rule. */
  violations: string[];
}

/**
 * Enable touch emulation on the page so Chromium reports
 * `(hover: none) and (pointer: coarse)` and the coarse-pointer CSS in
 * app.css actually applies. Without this the 44px rules are never exercised.
 */
async function enableCoarsePointer(page: Page,): Promise<void> {
  const cdp = await page.context().newCDPSession(page,);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5, },);
}

/**
 * Measure every visible interactive element in the chat shell and classify it
 * as passing (>=44px both axes), an intentional exception, or a violation.
 */
async function auditTapTargets(page: Page,): Promise<TapTargetAudit> {
  const coarse = await page.evaluate(() => matchMedia("(hover: none) and (pointer: coarse)",).matches);
  if (!coarse) { throw new Error("coarse-pointer emulation did not take effect",); }

  return page.evaluate(
    ({ selector, min, },) => {
      const exceptions: string[] = [];
      const violations: string[] = [];
      let checked = 0;

      const describe = (el: Element,) => {
        const testid = el.getAttribute("data-testid",);
        const type = el.getAttribute("type",);
        const cls = String(el.className ?? "",).trim().split(/\s+/,).slice(0, 3,).join(".",);
        const text = (el.textContent ?? "").trim().replace(/\s+/g, " ",).slice(0, 40,);
        const owner = el.closest("[data-testid]",)?.getAttribute("data-testid",);
        return `${el.tagName.toLowerCase()}${type ? `[type=${type}]` : ""}${cls ? `.${cls}` : ""}${
          testid ? ` testid=${testid}` : ""
        }${owner && owner !== testid ? ` in=${owner}` : ""}${text ? ` "${text}"` : ""}`;
      };

      // WCAG 2.5.5 inline exception: a link inside a sentence/block of text.
      const isInlineProseLink = (el: Element,) => {
        if (el.tagName !== "A") { return false; }
        if (getComputedStyle(el,).display !== "inline") { return false; }
        const parentText = (el.parentElement?.textContent ?? "").trim();
        const linkText = (el.textContent ?? "").trim();
        return parentText.length > linkText.length;
      };

      // A native checkbox/radio keeps its small intrinsic box; when its
      // wrapping <label> is itself a >=44px target, the label is what the
      // user taps (clicking anywhere in it toggles the control).
      const labelTargetSize = (el: Element,) => {
        if (el.tagName !== "INPUT") { return null; }
        const type = el.getAttribute("type",);
        if (type !== "checkbox" && type !== "radio") { return null; }
        const label = el.closest("label",);
        if (!label) { return null; }
        const rect = label.getBoundingClientRect();
        return rect.width >= min && rect.height >= min
          ? `${Math.round(rect.width,)}x${Math.round(rect.height,)}`
          : null;
      };

      for (const el of document.querySelectorAll(selector,)) {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el,);
        const visible = rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" &&
          style.display !== "none" && Number(style.opacity,) > 0;

        if (!visible) { continue; }

        checked += 1;
        const size = `${Math.round(rect.width,)}x${Math.round(rect.height,)}`;
        if (rect.width >= min && rect.height >= min) { continue; }
        const labelSize = labelTargetSize(el,);
        if (isInlineProseLink(el,)) {
          exceptions.push(`${describe(el,)} [${size}] - inline prose link (WCAG 2.5.5 inline exception)`,);
        } else if (labelSize) {
          exceptions.push(`${describe(el,)} [${size}] - native control inside a ${labelSize} label target`,);
        } else {
          violations.push(`${describe(el,)} [${size}]`,);
        }
      }

      return { checked, exceptions, violations, };
    },
    { selector: INTERACTIVE_SELECTOR, min: MIN_TARGET_PX, },
  );
}

/**
 * Open the chat view at a phone viewport and select the seeded solo chat.
 * The viewport is set BEFORE navigation so every tier renders mobile-first.
 */
async function openChatAtViewport(
  page: Page,
  url: string,
  viewport: { width: number; height: number },
): Promise<void> {
  await page.setViewportSize(viewport,);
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
    15_000,
  );
}

/** Close the chat list drawer so the shell is the thing under test. */
async function closeChatList(page: Page,): Promise<void> {
  // The chat-list drawer's own backdrop (strict: several panels ship one).
  const backdrop = page.locator(".panel-backdrop[x-show='$store.ui.showChatList']",);
  if (await backdrop.isVisible()) { await backdrop.click(); }
}

/** Horizontal overflow of the viewport element in px (must be <= 0). */
async function horizontalOverflow(page: Page,): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

/** Web-first poll for the badge count text to reach the expected depth. */
async function waitForBadgeCount(page: Page, count: number, timeoutMs = 15_000,): Promise<void> {
  await page.waitForFunction(
    (expected,) => document.querySelector("[data-testid='outbox-badge-count']",)?.textContent === String(expected,),
    count,
    { timeout: timeoutMs, },
  );
}

describe("Phone viewport shell + offline outbox badge (theme-4 AC4)", () => {
  let ctx: BrowserTestContext;

  beforeAll(async () => {
    ctx = await createBrowserTest();
    await seedAll(ctx.db,);
  }, 90_000,);

  afterAll(async () => {
    await ctx?.close();
  },);

  // Re-enabled 2026-11-18 (LANE-theme4-enqueue-fix; was skipped 2026-11-12): the ~1200px chat-header .actions row forced a
  // ~900px horizontal page overflow at 375/360 — FIXED by wrapping the row at
  // ≤768px (app.css, theme-4 AC4 slice). A residual 5px overflow remains
  // (game-canvas/chat-container/input-area clip correctly; one element is
  // still 5px wider than the viewport — the failure dump above names it).
  // Residual risk: the TASK-mobile-surface-audit-360px gap (5px) may still trip this.
  test("chat shell renders without horizontal overflow at 375px and 360px", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: SPEC_ALLOWLIST, },);

    try {
      for (const viewport of PHONE_VIEWPORTS) {
        await openChatAtViewport(page, ctx.url, viewport,);
        await closeChatList(page,);

        const overflowPx = await horizontalOverflow(page,);
        if (overflowPx > 0) {
          const offenders = await page.evaluate(() =>
            [...document.querySelectorAll("body *",),]
              .map((el,) => ({ el, rect: el.getBoundingClientRect(), }))
              .filter(({ rect, },) => rect.right > document.documentElement.clientWidth + 1)
              .slice(0, 12,)
              .map(({ el, rect, },) =>
                `${el.tagName.toLowerCase()}.${String(el.className,).slice(0, 60,)} testid=${
                  el.getAttribute("data-testid",) ?? "-"
                } right=${Math.round(rect.right,)} w=${Math.round(rect.width,)}`
              )
          );

          console.log(`[overflow-diag viewport=${viewport.width}] offenders:\n${offenders.join("\n",)}`,);
        }

        expect(overflowPx,).toBeLessThanOrEqual(0,);

        // Persistent shell surfaces start in their resting state.
        await page.locator("[data-testid='offline-banner']",).waitFor({ state: "hidden", timeout: 15_000, },);
        await page.locator("[data-testid='outbox-badge']",).waitFor({ state: "hidden", timeout: 15_000, },);
      }
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  // Re-enabled 2026-11-18 (LANE-theme4-enqueue-fix; was skipped 2026-11-12).
  // Root cause of the earlier enqueue-never-fires failures (fixed in
  // bootstrap.ts): the composer pre-send getters were plain-spread into
  // chatState, freezing sendBlockedReason at its bootstrap-time
  // "no_active_chat" snapshot and permanently disabling the send button —
  // clicks never reached sendMessage, so no outbox write ever happened.
  // mergeReactiveSource now preserves the getters as live properties.
  // Unit-level outbox behaviour (incl. the fixed classifier) is green.
  test("offline send queues under the banner and delivers on reconnect", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: SPEC_ALLOWLIST, },);

    // Capture frontend logger chatter so a silent send-path failure is visible.
    const consoleLog: string[] = [];
    page.on("console", (message,) => {
      const kind = message.type();
      if (kind === "info" || kind === "warning" || kind === "log" || kind === "error") {
        consoleLog.push(`${kind}: ${message.text().slice(0, 300,)}`,);
      }
    },);

    try {
      await openChatAtViewport(page, ctx.url, PHONE_VIEWPORTS[0]!,);
      await closeChatList(page,);

      // The composer's send gate re-enables once chat participants load; wait
      // for it while still ONLINE — going offline mid-load would cut the
      // participants fetch and leave the gate stuck closed.
      await page.locator("[data-testid='send-button']:not([disabled])",).waitFor({ timeout: 15_000, },);

      // Connectivity drops: the persistent banner appears.
      await ctx.browser.setOffline(true,);
      await page.locator("[data-testid='offline-banner']",).waitFor({ state: "visible", timeout: 15_000, },);

      // The send takes the offline fast-path — no POST — so the optimistic
      // row survives marked queued and the badge surfaces the queue depth.
      const sent = `offline-${Date.now()}`;
      await page.evaluate(() => {
        const calls: Array<[string, string,]> = [];
        (globalThis as { __setCalls?: Array<[string, string,]> }).__setCalls = calls;
        const proto = Storage.prototype as { setItem: (k: string, v: string,) => void };
        const orig = proto.setItem;
        proto.setItem = function(key: string, value: string,) {
          calls.push([key, value.slice(0, 120,),],);
          return orig.call(this, key, value,);
        };
      },);

      await page.fill("[data-testid='message-input']", sent,);
      const valueBefore = await page.inputValue("[data-testid='message-input']",);
      // Playwright click: waits for the send gate (which re-enables once chat
      // participants load) — a raw DOM click() silently no-ops on the
      // transiently disabled button.
      await page.click("[data-testid='send-button']", { timeout: 15_000, },);
      const immediate = await page.evaluate(() => {
        const scopes = document.querySelectorAll("[x-data='chatState()']",).length;
        const data = (globalThis as unknown as { Alpine?: { $data?: (el: Element,) => { messages?: unknown[] } } })
          .Alpine
          ?.$data?.(
            document.querySelector("[x-data='chatState()']",) ?? document.body,
          );

        return {
          scopes,
          msgs: data?.messages?.length ?? -1,
          input: (document.querySelector("[data-testid='message-input']",) as HTMLTextAreaElement | null)?.value ??
            null,
          outbox: localStorage.getItem("ll-outbox-v1",),
        };
      },);

      console.log(`[offline-diag] immediate=${JSON.stringify(immediate,)} valueBefore=${valueBefore}`,);
      // No fixed diag pause: the queued-indicator wait below is the poll.
      const after1s5 = await page.evaluate(() => {
        const alpine = (globalThis as unknown as {
          Alpine?: { $data?: (el: Element,) => { messages?: Array<{ id: string; status: string }> } };
        }).Alpine;

        return {
          outbox: localStorage.getItem("ll-outbox-v1",),
          input: (document.querySelector("[data-testid='message-input']",) as HTMLTextAreaElement | null)?.value ??
            null,
          msgs: alpine?.$data?.(document.querySelector("[x-data='chatState()']",) ?? document.body,)?.messages ?? null,
          setCalls: (globalThis as { __setCalls?: Array<[string, string,]> }).__setCalls ?? [],
        };
      },);

      console.log(`[offline-diag] after1s5=${JSON.stringify(after1s5,)}`,);
      try {
        await page.locator("[data-testid='queued-indicator']",).first().waitFor({
          state: "visible",
          timeout: 15_000,
        },);
      } catch (error: unknown) {
        const state = await getAlpineData<
          { messages: Array<{ id: string; status: string; content: string }>; activeChat: string }
        >(page, "[x-data='chatState()']",);

        const toasts = await page.locator(".toast-container",).textContent().catch(() => "none");
        const probe = await page.evaluate(() => ({
          onLine: navigator.onLine,
          desktopInput:
            (document.querySelector("[data-testid='message-input']",) as HTMLTextAreaElement | null)?.value ?? null,
          desktopInputs: document.querySelectorAll("[data-testid='message-input']",).length,
          sendButtons: document.querySelectorAll("[data-testid='send-button']",).length,
          sendBox: document.querySelector("[data-testid='send-button']",)?.getBoundingClientRect().toJSON() ?? null,
          mobileInput: (document.querySelector("#mobile-composer-input",) as HTMLInputElement | null)?.value ?? null,
          outboxRaw: localStorage.getItem("ll-outbox-v1",),
          queuedIndicators: document.querySelectorAll("[data-testid='queued-indicator']",).length,
          inputBox: document.querySelector("[data-testid='message-input']",)?.getBoundingClientRect().toJSON() ?? null,
          inputDisabled:
            (document.querySelector("[data-testid='message-input']",) as HTMLTextAreaElement | null)?.disabled ?? null,
        }));

        await page.screenshot({ path: ".tmp/offline-send-diag.png", fullPage: true, },);
        console.log(
          `[offline-diag] activeChat=${state.activeChat} messages=${
            JSON.stringify(state.messages,)
          } toasts=${toasts} probe=${JSON.stringify(probe,)}`,
        );

        console.log(`[offline-diag] valueBefore=${valueBefore}`,);
        console.log(`[offline-diag] console:\n${consoleLog.slice(-25,).join("\n",)}`,);
        throw error;
      }

      await page.locator("[data-testid='outbox-badge']",).waitFor({ state: "visible", timeout: 15_000, },);
      await waitForBadgeCount(page, 1,);

      // Reconnect: banner clears, the FIFO drain delivers the same message.
      await ctx.browser.setOffline(false,);
      await page.locator("[data-testid='offline-banner']",).waitFor({ state: "hidden", timeout: 15_000, },);
      await page.locator("#message-list",).getByText(sent,).first().waitFor({ timeout: 30_000, },);
      await page.locator("[data-testid='outbox-badge']",).waitFor({ state: "hidden", timeout: 15_000, },);

      const row = await ctx.db
        .selectFrom("messages",)
        .select(["content", "chat_id",],)
        .where("chat_id", "=", SEED.soloChat.id,)
        .where("content", "=", sent,)
        .executeTakeFirst();

      expect(row,).not.toBeNull();
    } finally {
      // A failure above must not leave the shared browser context offline for
      // the next test (setOffline is context-wide; pages share it).
      await ctx.browser.setOffline(false,).catch(() => null);
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  // Re-enabled 2026-11-18 (LANE-theme4-enqueue-fix) — same frozen send-gate
  // root cause as above (this test exercises the same enqueue path twice).
  // The pending list + discard UI stays unit-covered in outbox-badge.test.ts.
  test("outbox badge pending list supports per-entry discard with confirm", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: SPEC_ALLOWLIST, },);

    // confirm() dialogs must be ACCEPTED for the discard to proceed.
    const dialogs: string[] = [];
    page.on("dialog", (dialog,) => {
      dialogs.push(dialog.message(),);
      void dialog.accept();
    },);

    try {
      await openChatAtViewport(page, ctx.url, PHONE_VIEWPORTS[1]!,);
      await closeChatList(page,);

      // Same gate-open wait as the reconnect test: go offline only once the
      // composer is fully initialized (participants loaded).
      await page.locator("[data-testid='send-button']:not([disabled])",).waitFor({ timeout: 15_000, },);

      await ctx.browser.setOffline(true,);
      await page.locator("[data-testid='offline-banner']",).waitFor({ state: "visible", timeout: 15_000, },);

      for (const [text, count,] of [["discard-a", 1,], ["discard-b", 2,],] as const) {
        await page.fill("[data-testid='message-input']", text,);
        await page.click("[data-testid='send-button']",);
        await waitForBadgeCount(page, count,);
      }

      // Open the pending list: snippets + enqueued times are rendered.
      await page.click("[data-testid='outbox-badge-button']",);
      const list = page.locator("[data-testid='outbox-list']",);
      await list.waitFor({ state: "visible", timeout: 15_000, },);
      await list.getByText("discard-a",).waitFor({ timeout: 15_000, },);
      await list.getByText("discard-b",).waitFor({ timeout: 15_000, },);

      // Discard the first entry behind the confirm dialog.
      await page.locator("[data-testid='outbox-discard']",).first().click();
      await waitForBadgeCount(page, 1,);
      expect(dialogs.length,).toBeGreaterThanOrEqual(1,);

      // Discard the last entry: the queue empties and the badge hides.
      await page.locator("[data-testid='outbox-discard']",).first().click();
      await page.locator("[data-testid='outbox-badge']",).waitFor({ state: "hidden", timeout: 15_000, },);

      // The discarded sends never reach the server.
      await ctx.browser.setOffline(false,);
      await page.locator("[data-testid='offline-banner']",).waitFor({ state: "hidden", timeout: 15_000, },);
      const row = await ctx.db
        .selectFrom("messages",)
        .select(["content",],)
        .where("chat_id", "=", SEED.soloChat.id,)
        .where("content", "in", ["discard-a", "discard-b",],)
        .executeTakeFirst();

      expect(row,).toBeUndefined();
    } finally {
      // A failure above must not leave the shared browser context offline for
      // the next test (setOffline is context-wide; pages share it).
      await ctx.browser.setOffline(false,).catch(() => null);
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  // AC4 remaining leg: 44px coarse-pointer tap targets at a phone viewport.
  // Each viewport is measured with touch emulation on, so the
  // `(hover: none) and (pointer: coarse)` CSS in app.css actually applies.
  test("chat shell meets 44px tap targets under a coarse pointer", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: SPEC_ALLOWLIST, },);

    try {
      for (const viewport of PHONE_VIEWPORTS) {
        await openChatAtViewport(page, ctx.url, viewport,);
        await closeChatList(page,);
        await enableCoarsePointer(page,);

        // Message rows animate in (transform) on chat select; measuring
        // mid-animation shrinks targets below their CSS size. Wait for
        // the bulk-select labels to settle at their CSS size (or vanish).
        await page.waitForFunction(
          () => {
            const labels = [...document.querySelectorAll("[data-testid=message-select]",),];
            return labels.every((el,) => {
              const rect = el.getBoundingClientRect();
              return rect.width === 0 || (rect.width >= 44 && rect.height >= 44);
            },);
          },
          null,
          { timeout: 15_000, },
        );

        const audit = await auditTapTargets(page,);
        console.log(
          `[tap-audit viewport=${viewport.width}] checked=${audit.checked} exceptions=${audit.exceptions.length} violations=${audit.violations.length}`,
        );

        for (const exception of audit.exceptions) { console.log(`[tap-audit exception] ${exception}`,); }
        for (const violation of audit.violations) { console.log(`[tap-audit violation] ${violation}`,); }
        expect(
          audit.violations,
          `viewport ${viewport.width}x${viewport.height}: interactive elements below ${MIN_TARGET_PX}px on a coarse pointer`,
        ).toEqual([],);

        expect(audit.checked,).toBeGreaterThan(0,);
      }
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 90_000,);
});
