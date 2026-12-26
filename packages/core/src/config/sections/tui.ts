// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/tui.ts — TUI config section

/** Valid `[tui].symbols` modes. */
export const TUI_SYMBOL_MODES = ["auto", "always", "never",] as const;
export type TuiSymbolMode = (typeof TUI_SYMBOL_MODES)[number];

export const TUI_DEFAULTS = {
  enabled: true,
  // Sending a message blocks on a whole assistant generation (see
  // src/routes/messages/create.ts), so the shared 30s safeFetch default
  // aborts long RPG turns the server actually completes. Sized to the
  // server-side budget in `messages.generationTimeoutMs`.
  sendTimeoutMs: 300_000,
  // Recent harness runs requested by the TUI harness view. Was the
  // hardcoded RUN_LIMIT=25 in src/tui/harness/index.ts.
  harnessRunsLimit: 25,
  // Glyph tier: auto (Nerd Font on a TTY without NO_COLOR), always, or never.
  symbols: "auto" as TuiSymbolMode,
};

/** Inclusive bounds for `harnessRunsLimit`: a positive, capped page size. */
export const HARNESS_RUNS_LIMIT_BOUNDS = { min: 1, max: 200, } as const;

/**
 * Clamp a configured harness runs limit into {@link HARNESS_RUNS_LIMIT_BOUNDS};
 * non-finite/non-numeric values fall back to the shipped default.
 * @param value - configured runs limit
 * @returns bounded positive integer
 */
export function clampHarnessRunsLimit(value: number | undefined | null,): number {
  if (typeof value !== "number" || !Number.isFinite(value,)) { return TUI_DEFAULTS.harnessRunsLimit; }
  return Math.min(HARNESS_RUNS_LIMIT_BOUNDS.max, Math.max(HARNESS_RUNS_LIMIT_BOUNDS.min, Math.floor(value,),),);
}

/** */
export class TuiSection {
  enabled = TUI_DEFAULTS.enabled;
  sendTimeoutMs = TUI_DEFAULTS.sendTimeoutMs;
  harnessRunsLimit = TUI_DEFAULTS.harnessRunsLimit;
  symbols: TuiSymbolMode = TUI_DEFAULTS.symbols;
  // sessionToken intentionally has no default; absence = anonymous mode.
  // Config-only bearer credential: no UI surface may render or edit it.
  sessionToken?: string;

  /**
   * @param overrides
   */
  constructor(overrides?: Partial<TuiSection>,) {
    Object.assign(this, overrides,);
    // Normalize empty string from TOML into undefined so an accidental
    // blank token doesn't ship as a Bearer header and trip 401s.
    this.harnessRunsLimit = clampHarnessRunsLimit(this.harnessRunsLimit,);
    if (this.sessionToken === "") { this.sessionToken = undefined; }
  }
}

export type TuiConfig = TuiSection;

export const tuiMeta = {
  type: "object" as const,
  properties: {
    enabled: { type: "boolean", default: TUI_DEFAULTS.enabled, description: "Enable TUI mode", },
    sendTimeoutMs: {
      type: "integer",
      default: TUI_DEFAULTS.sendTimeoutMs,
      description: "Send-message timeout in ms; covers one full assistant generation",
    },
    harnessRunsLimit: {
      type: "integer",
      default: TUI_DEFAULTS.harnessRunsLimit,
      description: "Recent harness runs requested by the TUI harness view (bounded 1-200)",
    },
    symbols: {
      type: "string",
      enum: [...TUI_SYMBOL_MODES,],
      default: TUI_DEFAULTS.symbols,
      description: "Terminal symbol tier: auto (Nerd Font on a TTY without NO_COLOR), always, or never (plain UTF-8)",
    },
    sessionToken: {
      type: "string",
      description: "Bearer token for authenticated chat routes; omit to run anonymous against solo deployments.",
    },
  },
  required: ["enabled", "sendTimeoutMs",] as const,
};
