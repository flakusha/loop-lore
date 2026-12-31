// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Focused tests for the keymap-aware help overlay. */
import { afterEach, describe, expect, it, } from "bun:test";
import { setTuiKeymap, } from "./app-keys";
import { HelpOverlay, } from "./help-overlay";

afterEach(() => {
  setTuiKeymap(undefined,);
},);

describe("HelpOverlay", () => {
  it("shows global actions from the live keymap and includes search/notifications", () => {
    const overlay = new HelpOverlay();
    overlay.show();
    const text = overlay.render(100,).join("\n",);
    expect(text,).toContain("F1",);
    expect(text,).toContain("F9",);
    expect(text,).toContain("F10",);
    expect(text,).toContain("Search chats, messages, assets, characters",);
    expect(text,).toContain("Notifications",);
    expect(text,).toContain("Enter",);
    expect(text,).toContain("Tab",);
    expect(text,).toContain("Esc / q",);
    expect(text,).toContain("Ctrl+C",);
  });

  it("lists the live m palette, y/Y copy, and transcript scroll/select keys", () => {
    const overlay = new HelpOverlay();
    const text = overlay.render(120,).join("\n",);
    expect(text,).toContain("\u001b[1mm",);
    expect(text,).toContain("y / Y",);
    expect(text,).toContain("PageUp / PageDown",);
    expect(text,).toContain("Home / End / g / G",);
    expect(text,).toContain("u / d",);
    expect(text,).toContain("[ / ]",);
  });

  it("renders remapped keys from [tui].keymap instead of stale defaults", () => {
    setTuiKeymap({ search: "f12", },);
    const overlay = new HelpOverlay();
    overlay.show();
    const text = overlay.render(100,).join("\n",);
    expect(text,).toContain("F12",);
    expect(text,).not.toContain("F9",);
    expect(text,).toContain("F1",);
    expect(text,).toContain("F10",);
    expect(text,).toContain("Esc / q",);
  });

  it("renders remapped help/battle-log/clear-display keys instead of hardcoded ones", () => {
    setTuiKeymap({ help: "f11", battleLog: "f12", clearDisplay: "ctrl+u", },);
    const overlay = new HelpOverlay();
    overlay.show();
    const text = overlay.render(100,).join("\n",);
    expect(text,).toContain("F11 / ?",);
    expect(text,).toContain("F12",);
    expect(text,).toContain("Ctrl+U",);
    expect(text,).not.toContain("{bold}F4{/bold}",);
    expect(text,).not.toContain("{bold}B{/bold}",);
    expect(text,).not.toContain("Ctrl+L",);
  });

  it("opens and closes through the existing overlay lifecycle", () => {
    const overlay = new HelpOverlay();
    expect(overlay.isVisible(),).toBe(false,);
    overlay.show();
    expect(overlay.isVisible(),).toBe(true,);
    expect(overlay.dismiss(),).toBe(true,);
    expect(overlay.isVisible(),).toBe(false,);
  });
});
