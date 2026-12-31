// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Overlay show/hide wiring. */
import { describe, expect, it, } from "bun:test";
import { wireOverlayShowHide, } from "./overlay-wiring";

describe("wireOverlayShowHide", () => {
  it("wires show and hide onto the overlay", () => {
    let shown = 0;
    let hidden = 0;
    const overlay = {
      show: () => {
        shown++;
      },
      hide: () => {
        hidden++;
      },
    };

    const tui = {
      showOverlay: () => ({ setHidden: () => {}, }),
    } as unknown as Parameters<typeof wireOverlayShowHide>[1];

    wireOverlayShowHide(
      [overlay as Parameters<typeof wireOverlayShowHide>[0][number],],
      tui,
      overlay as never,
      () => {},
    );

    overlay.show();
    overlay.hide();
    expect(shown,).toBe(1,);
    expect(hidden,).toBe(1,);
  });
});
