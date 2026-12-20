// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Full-screen keyboard help. The single status row holding `tui.helpMap`
 * truncates at ordinary widths, so `?` and F4 open this framed list instead.
 */

import { renderFramed, } from "./frame";
import type { Component, Focusable, } from "./pi";

/** Key/label pairs, grouped by surface. */
const BINDINGS: readonly (readonly [string, string,][])[] = [
  [
    ["F1", "Chat picker",],
    ["F2", "Toggle asset sidebar",],
    ["F3", "Toggle harness panel",],
    ["F4 / ?", "This help",],
    ["F5", "Reload messages + provider health",],
    ["F6", "Models overlay",],
    ["F7", "Settings overlay",],
    ["F8", "Read-only admin dashboard",],
  ],
  [
    ["Enter", "Send (or accept a completion)",],
    ["Shift+Enter", "Insert a newline",],
    ["Up / Down", "Prompt history",],
    ["Tab", "Cycle completion, else input/transcript focus",],
    ["b", "Battle result log (when a battle ended)",],
    ["Ctrl+L", "Clear the transcript display",],
  ],
  [
    ["Esc / q", "Dismiss the active overlay, then quit",],
    ["Ctrl+C", "Press twice to quit",],
  ],
];

/** */
export class HelpOverlay implements Component, Focusable {
  focused = false;
  private visibleFlag = false;

  /** Show the overlay. */
  show(): void {
    this.visibleFlag = true;
  }

  /** Hide the overlay. */
  hide(): void {
    this.visibleFlag = false;
  }

  /** @returns whether the overlay is shown */
  isVisible(): boolean {
    return this.visibleFlag;
  }

  /**
   * Close the overlay when it is open (the shell routes Esc/q here first).
   * @returns true when it was visible and is now hidden
   */
  dismiss(): boolean {
    if (!this.visibleFlag) { return false; }
    this.visibleFlag = false;
    return true;
  }

  /** The shell global bindings own every key while help is open. */
  handleInput(_data: string,): void {
    /* no field to edit */
  }

  /** @param width - terminal columns */
  render(width: number,): readonly string[] {
    const rows: string[] = [];
    for (const group of BINDINGS) {
      for (const [key, label,] of group) {
        rows.push(`{bold}${key.padEnd(12,)}{/bold} ${label}`,);
      }

      rows.push("",);
    }

    rows.push("{gray-fg}Esc / q closes this help; the shell keeps running.{/gray-fg}",);
    return renderFramed({ title: "Help", rows, width: Math.max(24, width,), color: "cyan", },);
  }
}
