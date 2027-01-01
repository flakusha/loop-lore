// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The pins-panel partial binds `_pinsOpen`, `_pinsLoading` and `_pins`
 * directly; the Alpine slice must supply them from the first render.
 */
import { expect, test, } from "bun:test";
import { chatPins, } from "../chat-pins";

test("pins slice supplies the fields bound by pins-panel.html", () => {
  const state = { ...chatPins, activeChat: null, };

  expect(Array.isArray(state._pins,),).toBe(true,);
  expect(state._pinsLoading,).toBe(false,);
  expect(state._pinsOpen,).toBe(false,);

  state.togglePinsPanel!();
  expect(state._pinsOpen,).toBe(true,);
});
