// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser E2E: composer send-gate reason matrix.
 *
 * `computeSendBlocked` (`src/frontend/alpine/composer-pre-send/send-gate.ts`)
 * can block send for five reasons; `sendBlockedReasonText` supplies the tooltip
 * / skip-hint text and `HARD_GATE_REASONS` decides when the skip affordance
 * lights up. The input-to-reason derivation is unit-covered; this spec pins the
 * browser-visible half of the contract that no test asserted before: a disabled
 * button carrying the reason's own title, and `turn-skip-hint` only for the four
 * reasons a skip can actually resolve (never for `no_active_chat`).
 *
 * The gate's module-level inputs (notably the VN pending-decision flag) are not
 * reachable from the page, so the test replaces `sendBlockedReason` with a
 * writable reactive property on the live chat state. `sendGateHint` /
 * `turnSkipSuggested` stay the real getters, so the text and skip matrix under
 * test are production code.
 */
import { ChatMode, ChatType, } from "@/db/enums";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { type BrowserTestContext, createBrowserTest, } from "../../helpers/browser-server";
import { trackPageErrors, waitForAlpineReady, waitForAlpineState, waitForDomState, } from "../../helpers/htmx-alpine";
import { SEED, seedAll, } from "../../helpers/seed";

const CHAT_ID = "13000001-0000-4000-a000-000000000001";
const CHAT_STATE = "[x-data='chatState()']";
const SPEC_ALLOWLIST = [/404 \(Not Found\)/, /401 \(Unauthorized\)/, /Failed to load resource/,];

const REASON_CASES = [
  {
    reason: "no_active_chat",
    text: "Open a chat before sending.",
    skip: false,
  },
  {
    reason: "pending_choice",
    text: "Resolve the pending choice before sending — skip it from the card.",
    skip: true,
  },
  {
    reason: "chat_paused",
    text: "Chat is paused.",
    skip: true,
  },
  {
    reason: "no_actor_selected",
    text: "Pick a character to send as.",
    skip: true,
  },
  {
    reason: "not_your_turn",
    text: "It's not your turn — wait for the current speaker.",
    skip: true,
  },
] as const;

type GateState = {
  activeChat: string | null;
  sendBlockedReason: string | null;
  sendGateHint: string;
  turnSkipSuggested: boolean;
};

describe("Composer send-gate reason matrix", () => {
  let ctx: BrowserTestContext;

  beforeAll(async () => {
    ctx = await createBrowserTest();
    await seedAll(ctx.db,);

    // Same turn-based fixture shape as group-chat-matrix.browser.ts:31-41: a
    // real round_robin group chat, so the page owns a live chatState component
    // with participants before the reason matrix drives its getter.
    await ctx.db
      .insertInto("chats",)
      .values({
        id: CHAT_ID,
        name: "Send Gate Matrix E2E",
        type: ChatType.Group,
        mode: ChatMode.Story,
        turn_strategy: "round_robin",
        created_by: SEED.solo.id,
      },)
      .onConflict((oc,) => oc.column("id",).doNothing())
      .execute();

    for (
      const [actorId, role,] of [
        [SEED.solo.id, "owner",],
        [SEED.soloCharacter.id, "member",],
      ] as const
    ) {
      await ctx.db
        .insertInto("chat_participants",)
        .values({ chat_id: CHAT_ID, actor_id: actorId, role_in_chat: role, },)
        .onConflict((oc,) => oc.columns(["chat_id", "actor_id",],).doNothing())
        .execute();
    }

    await ctx.db
      .insertInto("chat_owners",)
      .values({ chat_id: CHAT_ID, user_id: SEED.solo.id, },)
      .onConflict((oc,) => oc.columns(["chat_id", "user_id",],).doNothing())
      .execute();
    // A standalone run builds the frontend inside createBrowserTest; the full
    // suite hands down a prebuilt tree instead. The cold build measured ~5 min
    // on the reference box, so the 90s default killed the hook every time.
  }, 600_000,);

  afterAll(async () => {
    await ctx?.close();
  },);

  test("disabled button title, hint text and skip affordance match every reason", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page, { allowlist: SPEC_ALLOWLIST, },);

    // Make `sendBlockedReason` read a reactive test slot on the live chat
    // state; sendGateHint / turnSkipSuggested remain production getters.
    const installReasonSource = async () => {
      await page.evaluate((selector,) => {
        const el = document.querySelector<HTMLElement>(selector,) as HTMLElement & {
          _x_dataStack?: Record<string, unknown>[];
        };

        const state = el?._x_dataStack?.[0];
        if (!state) { throw new Error(`Missing chatState data on ${selector}`,); }

        // A getter over a private slot is invisible to Alpine's effect tracking:
        // the DOM bindings keep the dependency set they had before the override
        // and only refresh incidentally. Replace the accessor with a writable
        // reactive property so each write invalidates the bindings that read it.
        Object.defineProperty(state, "sendBlockedReason", {
          configurable: true,
          enumerable: true,
          writable: true,
          value: null,
        },);
      }, CHAT_STATE,);
    };

    const setReason = async (reason: string | null,) => {
      await page.evaluate(
        ([selector, value,],) => {
          const el = document.querySelector<HTMLElement>(selector,) as HTMLElement & {
            _x_dataStack?: Record<string, unknown>[];
          };

          const state = el?._x_dataStack?.[0];
          if (!state) { throw new Error(`Missing chatState data on ${selector}`,); }

          state.sendBlockedReason = value;
        },
        [CHAT_STATE, reason,] as [string, string | null,],
      );
    };

    // Re-sync the hint's bindings once the gate state has settled. The getter
    // override leaves the x-show/x-text effects with a dependency set captured
    // from the production accessor, so they only refresh incidentally; and
    // x-show's toggle is once-wrapped (a re-show goes through setTimeout), so
    // re-running its effect is not a reliable DOM sync either. Re-run the
    // descendant effects for x-text, then apply the hint's own x-show
    // expression synchronously through Alpine's evaluator and the same
    // doShow/doHide the directive uses. The expression is read off the element,
    // so it cannot drift from the template.
    const syncHintBindings = async () => {
      await page.evaluate(() => {
        const hint = document.querySelector<HTMLElement>("[data-testid='turn-skip-hint']",);
        if (!hint) { throw new Error("Missing turn-skip-hint",); }
        for (const bound of hint.querySelectorAll<HTMLElement>("*",)) {
          (bound as HTMLElement & { _x_runEffects?: () => void })._x_runEffects?.();
        }

        const globalHost = window as unknown as {
          Alpine?: { evaluate: (el: Element, expression: string,) => unknown };
        };

        const alpine = globalHost.Alpine;
        const showExpression = hint.getAttribute("x-show",);
        if (!alpine || !showExpression) {
          throw new Error("turn-skip-hint is missing its Alpine x-show binding",);
        }

        const visible = Boolean(alpine.evaluate(hint, showExpression,),);
        const shown = hint as HTMLElement & { _x_doShow?: () => void; _x_doHide?: () => void };
        if (visible) { shown._x_doShow?.(); }
        else { shown._x_doHide?.(); }
      },);
    };

    try {
      await page.goto(`${ctx.url}/views/chat?chatid=${CHAT_ID}`, {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      },);

      await page.locator("[data-testid='chat-header']",).waitFor({ state: "attached", timeout: 30_000, },);
      await waitForAlpineReady(page, 15_000,);
      await waitForAlpineState<GateState>(
        page,
        CHAT_STATE,
        (state,) => state.activeChat === CHAT_ID,
        15_000,
      );

      await installReasonSource();

      for (const { reason, text, skip, } of REASON_CASES) {
        await setReason(reason,);

        await waitForAlpineState<GateState>(
          page,
          CHAT_STATE,
          (state,) =>
            state.sendBlockedReason === reason &&
            state.sendGateHint === text &&
            state.turnSkipSuggested === skip,
          10_000,
        );

        await waitForDomState(page, () => {
          const button = document.querySelector<HTMLButtonElement>("[data-testid='send-button']",);
          const stateEl = document.querySelector<HTMLElement>("[x-data='chatState()']",) as
            | (HTMLElement & { _x_dataStack?: { sendGateHint?: string }[] })
            | null;

          const hint = (stateEl?._x_dataStack?.[0] as { sendGateHint?: string } | undefined)?.sendGateHint;
          return button?.disabled === true && button.title === hint;
        }, 10_000,);

        // Web-first DOM assertion: the hint's visibility must follow the same
        // explicit state/DOM synchronization as the disabled-button check.
        // The predicate is serialized into the page, so its expected value is
        // baked into one of two literal variants (no captured locals).
        const hintIsVisible = () => {
          const hintEl = document.querySelector<HTMLElement>("[data-testid='turn-skip-hint']",);
          if (!hintEl) { return false; }
          const style = getComputedStyle(hintEl,);
          const box = hintEl.getBoundingClientRect();
          const action = hintEl.querySelector<HTMLElement>("[data-testid='turn-skip-hint-action']",);
          const actionBox = action?.getBoundingClientRect();
          return style.display !== "none" && style.visibility !== "hidden" &&
            box.width > 0 && box.height > 0 &&
            action !== null && getComputedStyle(action,).visibility !== "hidden" &&
            actionBox !== undefined && actionBox.width > 0 && actionBox.height > 0;
        };

        const hintIsHidden = () => {
          const hintEl = document.querySelector<HTMLElement>("[data-testid='turn-skip-hint']",);
          if (!hintEl) { return true; }
          const style = getComputedStyle(hintEl,);
          const box = hintEl.getBoundingClientRect();
          return style.display === "none" || style.visibility === "hidden" ||
            box.width === 0 || box.height === 0;
        };

        await syncHintBindings();
        await waitForDomState(page, skip ? hintIsVisible : hintIsHidden, 10_000,);

        const hint = page.locator("[data-testid='turn-skip-hint']",);
        if (skip) {
          expect((await hint.locator("span",).textContent())?.trim(),).toBe(text,);
        }
      }

      // Unblocked state: the gate clears the title and the skip hint together.
      await setReason(null,);
      await waitForAlpineState<GateState>(
        page,
        CHAT_STATE,
        (state,) => state.sendBlockedReason === null && state.turnSkipSuggested === false,
        10_000,
      );

      await page.locator("[data-testid='send-button']:not([disabled])",).waitFor({ timeout: 15_000, },);
      expect(await page.locator("[data-testid='send-button']",).getAttribute("title",),).toBe("Send",);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 90_000,);
});
