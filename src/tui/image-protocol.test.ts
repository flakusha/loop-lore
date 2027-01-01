// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import {
  detectTerminalImageSupport,
  formatTerminalImageDetection,
  resolveTerminalImageProtocol,
  TERMINAL_IMAGE_PREFERENCES,
  TERMINAL_IMAGE_PROTOCOLS,
} from "./image-protocol";

describe("terminal image contract", () => {
  it("keeps preferences aligned with detectable protocols", () => {
    expect(TERMINAL_IMAGE_PROTOCOLS,).toEqual(["kitty", "iterm2", "sixel", "none",],);

    expect(TERMINAL_IMAGE_PREFERENCES,).toEqual([
      "auto",
      "kitty",
      "iterm2",
      "sixel",
      "off",
    ],);
  });
});

describe("detectTerminalImageSupport", () => {
  it("detects kitty by KITTY_WINDOW_ID", () => {
    const out = detectTerminalImageSupport({ KITTY_WINDOW_ID: "1", TERM: "xterm-256color", },);
    expect(out.supported,).toContain("kitty",);
    expect(out.chosen,).toBe("kitty",);
  });

  it("detects iTerm2 and WezTerm", () => {
    expect(detectTerminalImageSupport({ TERM_PROGRAM: "iTerm.app", },).chosen,).toBe("iterm2",);
    expect(detectTerminalImageSupport({ TERM_PROGRAM: "WezTerm", },).chosen,).toBe("iterm2",);
  });

  it("detects sixel hints", () => {
    const out = detectTerminalImageSupport({ TERM: "xterm-sixel", },);
    expect(out.supported,).toContain("sixel",);
    expect(out.chosen,).toBe("sixel",);
  });

  it("returns none for unknown terminals", () => {
    expect(detectTerminalImageSupport({ TERM: "xterm-256color", },),).toEqual({
      supported: [],
      chosen: "none",
      reason: "no known terminal image protocol hint",
    },);
  });

  it("returns none for dumb/NO_COLOR", () => {
    expect(detectTerminalImageSupport({ TERM: "dumb", },).chosen,).toBe("none",);
    expect(detectTerminalImageSupport({ TERM: "xterm-256color", NO_COLOR: "1", },).chosen,).toBe("none",);
  });
});

describe("resolveTerminalImageProtocol", () => {
  it("defaults off only when preference is off", () => {
    const env = { KITTY_WINDOW_ID: "1", };
    expect(resolveTerminalImageProtocol("auto", env,).chosen,).toBe("kitty",);
    expect(resolveTerminalImageProtocol("off", env,).chosen,).toBe("none",);
  });

  it("honors explicit supported preference", () => {
    const env = { TERM_PROGRAM: "WezTerm", TERM: "xterm-256color", };
    expect(resolveTerminalImageProtocol("iterm2", env,).chosen,).toBe("iterm2",);
  });

  it("falls back when preferred protocol is not detected", () => {
    const out = resolveTerminalImageProtocol("kitty", { TERM_PROGRAM: "iTerm.app", },);
    expect(out.chosen,).toBe("none",);
    expect(out.reason,).toContain("not detected",);
  });
});

describe("formatTerminalImageDetection", () => {
  it("formats one-line diagnostics text", () => {
    const text = formatTerminalImageDetection({
      supported: ["kitty",],
      chosen: "kitty",
      reason: "detected via env (kitty)",
    },);

    expect(text,).toContain("image protocol: kitty",);
    expect(text,).toContain("supported: kitty",);
  });
});
