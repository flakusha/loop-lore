// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Terminal inline-image capability probe (IMG-P1).
 *
 * Pure/env-based detection only — no terminal query escape sequences, no
 * rendering. Default is conservative: unknown terminal => none.
 */

export const TERMINAL_IMAGE_PROTOCOLS = ["kitty", "iterm2", "sixel", "none",] as const;
export type TerminalImageProtocol = (typeof TERMINAL_IMAGE_PROTOCOLS)[number];

export const TERMINAL_IMAGE_PREFERENCES = ["auto", "kitty", "iterm2", "sixel", "off",] as const;
export type TerminalImagePreference = (typeof TERMINAL_IMAGE_PREFERENCES)[number];

/** Detection result for diagnostics and future renderers. */
export interface TerminalImageDetection {
  supported: Exclude<TerminalImageProtocol, "none">[];
  chosen: TerminalImageProtocol;
  reason: string;
}

/** Env shape used by detection (injectable for tests). */
export type ImageProbeEnv = Record<string, string | undefined>;

/** Detect supported terminal image protocols from environment hints. */
export function detectTerminalImageSupport(env: ImageProbeEnv = process.env,): TerminalImageDetection {
  const term = (env.TERM ?? "").toLowerCase();
  const termProgram = (env.TERM_PROGRAM ?? "").toLowerCase();
  const kitty = !!env.KITTY_WINDOW_ID || term.includes("kitty",);
  const iterm2 = termProgram === "iterm.app" || termProgram === "wezterm" || !!env.WEZTERM_EXECUTABLE;
  const sixel = term.includes("sixel",) || term === "mlterm" || term === "yaft-256color" || term === "foot";

  if (term === "dumb" || (env.NO_COLOR === "1" && !kitty && !iterm2)) {
    return { supported: [], chosen: "none", reason: "dumb/NO_COLOR terminal", };
  }

  const supported: Exclude<TerminalImageProtocol, "none">[] = [];
  if (kitty) { supported.push("kitty",); }
  if (iterm2) { supported.push("iterm2",); }
  if (sixel) { supported.push("sixel",); }

  if (supported.length === 0) {
    return { supported, chosen: "none", reason: "no known terminal image protocol hint", };
  }

  return { supported, chosen: supported[0]!, reason: `detected via env (${supported.join(",",)})`, };
}

/** Resolve preferred protocol against detection; default-off when preference is off. */
export function resolveTerminalImageProtocol(
  preference: TerminalImagePreference = "auto",
  env: ImageProbeEnv = process.env,
): TerminalImageDetection {
  const detected = detectTerminalImageSupport(env,);
  if (preference === "off") {
    return { ...detected, chosen: "none", reason: "disabled by preference", };
  }

  if (preference === "auto") { return detected; }

  if (detected.supported.includes(preference,)) {
    return { ...detected, chosen: preference, reason: `forced by preference (${preference})`, };
  }

  return {
    ...detected,
    chosen: "none",
    reason: `preferred ${preference} not detected`,
  };
}

/** One-line summary for diagnostics/help. */
export function formatTerminalImageDetection(detection: TerminalImageDetection,): string {
  const supported = detection.supported.length > 0 ? detection.supported.join(",",) : "none";
  return `image protocol: ${detection.chosen} (supported: ${supported}; ${detection.reason})`;
}
