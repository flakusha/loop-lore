// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Show/hide plumbing for full-screen overlays owned by the TUI engine. */
import type { OverlayHandle, TUI, } from "./pi";

type OverlayComponent = Parameters<TUI["showOverlay"]>[0] & {
  show(): void;
  hide(): void;
};

/** Route overlay show/hide through the engine handle, refreshing harness on open. */
export function wireOverlayShowHide(
  overlays: readonly OverlayComponent[],
  tui: TUI,
  harness: OverlayComponent,
  onHarnessShown: () => void,
): void {
  for (const overlay of overlays) {
    const originalShow = overlay.show.bind(overlay,);
    const originalHide = overlay.hide.bind(overlay,);
    let handle: OverlayHandle | null = null;
    overlay.show = (): void => {
      if (handle) { handle.setHidden(false,); }
      else {
        handle = tui.showOverlay(overlay, {
          fullscreen: true,
          anchor: "top-left",
          // No mouse handlers exist in src/tui: keep native select/copy working.
          mouseTracking: false,
        },);
      }

      originalShow();
      if (overlay === harness) { onHarnessShown(); }
    };

    overlay.hide = (): void => {
      handle?.setHidden(true,);
      originalHide();
    };
  }
}
