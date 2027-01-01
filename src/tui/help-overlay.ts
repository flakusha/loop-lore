// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//
/**
 * Full-screen keyboard help. The single status row holding `tui.helpMap`
 * truncates at ordinary widths, so `?` and F4 open this framed list instead.
 */

import { formatTuiKey, type TuiGlobalAction, tuiKeyFor, } from "./app-keys";
import { renderFramed, } from "./frame";
import { tuiT, } from "./i18n";
import type { Component, Focusable, } from "./pi";

/** Key/label pairs, grouped by surface. */
type BindingRow = readonly [key: string, label: string,];

const remapped = (action: TuiGlobalAction,): string => formatTuiKey(tuiKeyFor(action,),);

function bindingGroups(): readonly (readonly BindingRow[])[] {
  return [
    [
      [remapped("chatPicker",), "tui.help.binding.chatPicker",],
      [remapped("assets",), "tui.help.binding.toggleAssetSidebar",],
      [remapped("harness",), "tui.help.binding.toggleHarnessPanel",],
      [`${remapped("help",)} / ?`, "tui.help.binding.thisHelp",],
      [remapped("refresh",), "tui.help.binding.reloadMessages",],
      [remapped("models",), "tui.help.binding.modelsOverlay",],
      [remapped("settings",), "tui.help.binding.settingsOverlay",],
      [remapped("admin",), "tui.help.binding.adminDashboard",],
      [remapped("search",), "tui.help.binding.search",],
      [remapped("notifications",), "tui.help.binding.notifications",],
    ],
    [
      ["Enter", "tui.help.binding.send",],
      ["Shift+Enter", "tui.help.binding.newline",],
      ["Up / Down", "tui.help.binding.promptHistory",],
      ["Tab", "tui.help.binding.cycleCompletion",],
      [remapped("battleLog",), "tui.help.binding.battleLog",],
      [remapped("clearDisplay",), "tui.help.binding.clearTranscript",],
      ["m", "tui.help.binding.messageActions",],
      ["y / Y", "tui.help.binding.copyMessageTranscript",],
      ["PageUp / PageDown", "tui.help.binding.transcriptScrollPage",],
      ["Home / End / g / G", "tui.help.binding.transcriptJump",],
      ["u / d", "tui.help.binding.transcriptHalfPage",],
      ["[ / ]", "tui.help.binding.transcriptSelect",],
    ],
    [
      ["Esc / q", "tui.help.binding.dismissOrQuit",],
      ["Ctrl+C", "tui.help.binding.pressTwiceToQuit",],
    ],
  ];
}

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
    for (const group of bindingGroups()) {
      for (const [key, label,] of group) {
        rows.push(`{bold}${key.padEnd(12,)}{/bold} ${tuiT(label,)}`,);
      }

      rows.push("",);
    }

    rows.push(`{gray-fg}${tuiT("tui.help.footer",)}{/gray-fg}`,);
    return renderFramed({ title: tuiT("tui.help.title",), rows, width: Math.max(24, width,), color: "cyan", },);
  }
}
