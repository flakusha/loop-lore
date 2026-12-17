// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat input field built on pi-tui's multi-line `Editor`.
 *
 * The editor brings multi-line editing (Enter submits, Shift+Enter inserts a
 * newline), paste, undo/redo, a kill ring and Up/Down prompt history - things
 * the old single-line `Input` lacked. `setValue`/`getValue` are thin aliases
 * over `setText`/`getText` so the chat call sites (and their tests) keep the
 * pre-editor vocabulary instead of churning every caller.
 */

import { Editor, getEditorTheme, } from "../pi";

/**
 * pi-tui multi-line `Editor` with the chat field value aliases.
 *
 * The editor brings multi-line paste, undo/redo, a kill ring and Up/Down
 * prompt history; `setValue`/`getValue` keep the chat call sites (and their
 * tests) on the pre-editor vocabulary. Enter submits, Shift+Enter inserts a
 * newline (editor defaults).
 */
export class ChatInputField extends Editor {
  /** */
  constructor() {
    super(getEditorTheme(),);
    // The chat frame already draws the input box.
    this.setBorderVisible(false,);
    this.setPromptGutter("> ",);
  }

  /** @param value - replacement buffer text */
  setValue(value: string,): void {
    this.setText(value,);
  }

  /** @returns the current buffer text */
  getValue(): string {
    return this.getText();
  }
}
