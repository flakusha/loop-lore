// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * VN battle-result overlay tests on the shared VN fake DOM: no-op outside VN,
 * open content/roles, focus move + restore, close control, Escape, and the
 * reduced-motion opt-out.
 */
import { afterEach, beforeEach, describe, expect, test as bunTest, } from "bun:test";
import type { BattleSummaryView, } from "../battle/commands";
import { type FakeDom, type FakeEl, installVnFakeDom, makeEl, } from "../tests/vn-fake-dom";
import { lastFocusedEl, } from "../tests/vn-fake-element";
import { dismissBattleResultOverlay, showBattleResultOverlay, } from "./battle-result-overlay";
import { state, } from "./scene-renderer/state";

// Serial: swaps globalThis DOM + the renderer singleton per test.
const test = bunTest.serial;

let dom: FakeDom;

beforeEach(() => {
  dom = installVnFakeDom();
  state.container = null;
},);

afterEach(() => {
  dismissBattleResultOverlay();
  state.container = null;
  dom.restore();
},);

const summary: BattleSummaryView = {
  battleId: "b1",
  over: true,
  winner: "player",
  rounds: 3,
  survivors: ["Hero",],
  fallen: ["Ogre",],
  lines: ["**Combat over - the party win!**", "Rounds: 3",],
  prose: "The dust settles.",
};

function mountHost(): FakeEl {
  const host = makeEl();
  state.container = host as unknown as HTMLElement;
  return host;
}

describe("showBattleResultOverlay", () => {
  test("no-ops when the VN renderer is not mounted", () => {
    expect(showBattleResultOverlay(summary,),).toBeNull();
  });

  test("mounts a non-modal result card over the VN stage", () => {
    const host = mountHost();
    const overlay = showBattleResultOverlay(summary,) as unknown as FakeEl;

    expect(host.children,).toHaveLength(1,);
    expect(overlay.className,).toContain("vn-battle-result-overlay",);
    expect(overlay.getAttribute("role",),).toBe("dialog",);
    expect(overlay.getAttribute("aria-modal",),).toBe("false",);
    expect(overlay.dataset.reducedMotion,).toBe("false",);

    const card = overlay.children[0]!;
    expect(card.className,).toContain("vn-battle-result-card",);
    expect(card.className,).toContain("is-victory",);
    expect(card.children.map((child,) => child.textContent),).toEqual([
      "Victory",
      "Combat over - the party win!",
      "Rounds: 3",
      "The dust settles.",
      "Close",
    ],);
  });

  test("escapes summary text as text, never markup", () => {
    const host = mountHost();
    const overlay = showBattleResultOverlay({
      ...summary,
      lines: ["<img src=x onerror=alert(1)>",],
      prose: "<b>bold</b>",
    },) as unknown as FakeEl;

    expect(overlay.children[0]!.children[1]!.textContent,).toBe("<img src=x onerror=alert(1)>",);
    expect(overlay.children[0]!.children[2]!.textContent,).toBe("<b>bold</b>",);
    expect(host.children,).toHaveLength(1,);
  });

  test("moves focus to the close control", () => {
    mountHost();
    const overlay = showBattleResultOverlay(summary,) as unknown as FakeEl;
    expect(lastFocusedEl(),).toBe(overlay.children[0]!.children.at(-1,)!,);
  });

  test("close control dismisses and restores the previous focus", () => {
    const host = mountHost();
    const trigger = makeEl("button",);
    // The fake document has no activeElement surface; the test supplies one
    // to prove focus is restored to where it came from.
    const fakeDoc = globalThis.document as unknown as { activeElement: unknown };
    fakeDoc.activeElement = trigger;

    const overlay = showBattleResultOverlay(summary,) as unknown as FakeEl;
    overlay.children[0]!.children.at(-1,)!.dispatch("click",);

    expect(host.children,).toHaveLength(0,);
    expect(lastFocusedEl(),).toBe(trigger,);
  });

  test("Escape dismisses the overlay", () => {
    const host = mountHost();
    let prevented = false;
    const overlay = showBattleResultOverlay(summary,) as unknown as FakeEl;

    overlay.dispatch("keydown", {
      key: "Escape",
      preventDefault: () => {
        prevented = true;
      },
    },);

    expect(prevented,).toBe(true,);
    expect(host.children,).toHaveLength(0,);
  });

  test("marks reduced motion so the entrance animation is skipped", () => {
    dom.reducedMotion.value = true;
    mountHost();
    const overlay = showBattleResultOverlay(summary,) as unknown as FakeEl;
    expect(overlay.dataset.reducedMotion,).toBe("true",);
  });
});
