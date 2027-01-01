// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared terminal symbol table and symbol-mode resolution.
 *
 * Glyphs are keyed by semantic name across three tiers:
 * - `nerd`: Nerd Font private-use glyphs (pi-tui NERD_SYMBOLS picks)
 * - `utf`: the TUI's existing UTF-8 glyphs (byte-identical to prior output)
 * - `ascii`: plain ASCII for terminals without UTF-8
 *
 * Resolution precedence: env `LOOP_LORE_SYMBOLS` > config `tui.symbols` > `auto`.
 * Explicit env tier pins (`nerd`/`utf`/`ascii`) always win, even when stdout is
 * not a TTY. Otherwise `auto` selects Nerd Font glyphs only on a TTY with
 * `NO_COLOR` unset; non-TTY output stays on `utf` for UTF-8 locales and falls
 * back to `ascii` for `C`/`POSIX`/unset locales.
 */

/** Environment override for the symbol mode or tier. */
export const SYMBOL_MODE_ENV = "LOOP_LORE_SYMBOLS";

/** Config-level symbol modes (`tui.symbols`). */
export type SymbolMode = "auto" | "always" | "never";

/** Renderable glyph tiers. */
export type SymbolTier = "nerd" | "utf" | "ascii";

/** Semantic names for every symbol the TUI and CLI can emit. */
export type SymbolName =
  | "runOk"
  | "runFail"
  | "cursor"
  | "checkboxOn"
  | "checkboxOff"
  | "separator"
  | "bullet"
  | "ellipsis"
  | "warning"
  | "arrowLeft"
  | "arrowRight"
  | "boxTopLeft"
  | "boxTopRight"
  | "boxBottomLeft"
  | "boxBottomRight"
  | "boxHorizontal"
  | "boxVertical";

type SymbolTable = Partial<Record<SymbolName, string>>;

/** Every semantic symbol name in table order. */
export const SYMBOL_NAMES: readonly SymbolName[] = [
  "runOk",
  "runFail",
  "cursor",
  "checkboxOn",
  "checkboxOff",
  "separator",
  "bullet",
  "ellipsis",
  "warning",
  "arrowLeft",
  "arrowRight",
  "boxTopLeft",
  "boxTopRight",
  "boxBottomLeft",
  "boxBottomRight",
  "boxHorizontal",
  "boxVertical",
];

const UTF_SYMBOLS: Record<SymbolName, string> = {
  runOk: "✔",
  runFail: "✘",
  cursor: "▸",
  checkboxOn: "[x]",
  checkboxOff: "[ ]",
  separator: "·",
  bullet: "•",
  ellipsis: "…",
  warning: "⚠",
  arrowLeft: "←",
  arrowRight: "→",
  boxTopLeft: "┌",
  boxTopRight: "┐",
  boxBottomLeft: "└",
  boxBottomRight: "┘",
  boxHorizontal: "─",
  boxVertical: "│",
};

/**
 * PUA codepoints mirror pi-tui's nerd preset. Box rules, separators and the
 * ellipsis intentionally stay out of this table so per-glyph fallback degrades
 * them to the UTF tier instead of boxing a Nerd Font icon into a rule.
 */
const NERD_SYMBOLS: SymbolTable = {
  runOk: "\uf00c",
  runFail: "\uf00d",
  cursor: "\uf054",
  checkboxOn: "\uf14a",
  checkboxOff: "\uf096",
  bullet: "\uf111",
  warning: "\uf12a",
  arrowLeft: "\uf060",
  arrowRight: "\uf061",
};

const ASCII_SYMBOLS: Record<SymbolName, string> = {
  runOk: "+",
  runFail: "x",
  cursor: ">",
  checkboxOn: "[x]",
  checkboxOff: "[ ]",
  separator: "|",
  bullet: "*",
  ellipsis: "...",
  warning: "!",
  arrowLeft: "<-",
  arrowRight: "->",
  boxTopLeft: "+",
  boxTopRight: "+",
  boxBottomLeft: "+",
  boxBottomRight: "+",
  boxHorizontal: "-",
  boxVertical: "|",
};

const SYMBOL_TABLES: Record<SymbolTier, SymbolTable> = {
  nerd: NERD_SYMBOLS,
  utf: UTF_SYMBOLS,
  ascii: ASCII_SYMBOLS,
};

const TIER_FALLBACKS: Record<SymbolTier, readonly SymbolTier[]> = {
  nerd: ["nerd", "utf", "ascii",],
  utf: ["utf", "ascii",],
  ascii: ["ascii",],
};

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Mode configured from `[tui].symbols` at boot; env overrides it. */
let configuredMode: SymbolMode | undefined;

/** Injection points for {@link resolveSymbolMode} / {@link resolveSymbolTier}. */
export interface SymbolModeOptions {
  /** Config `tui.symbols` value; defaults to the last {@link configureSymbols} call. */
  configMode?: SymbolMode;
  /** Environment map; defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /** Whether stdout is an interactive terminal; defaults to `process.stdout.isTTY`. */
  isTTY?: boolean;
}

function parseMode(raw: string | undefined,): SymbolMode | undefined {
  const value = raw?.trim().toLowerCase();
  if (value === "auto" || value === "always" || value === "never") { return value; }
  return undefined;
}

function parseTier(raw: string | undefined,): SymbolTier | undefined {
  const value = raw?.trim().toLowerCase();
  if (value === "nerd") { return "nerd"; }
  if (value === "utf" || value === "utf8") { return "utf"; }
  if (value === "ascii" || value === "plain") { return "ascii"; }
  return undefined;
}

function localeSupportsUtf8(env: Record<string, string | undefined>,): boolean {
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || "";
  return /utf-?8/i.test(locale,);
}

function isRenderable(value: unknown,): value is string {
  return typeof value === "string" && value.length > 0 && !value.includes("\uFFFD",) &&
    !LONE_SURROGATE.test(value,);
}

/**
 * Record the configured `[tui].symbols` mode for later resolutions.
 * @param mode - validated config mode, or undefined to reset to `auto`
 */
export function configureSymbols(mode: SymbolMode | undefined,): void {
  configuredMode = mode;
}

/**
 * Resolve the configured symbol mode. Precedence: env `LOOP_LORE_SYMBOLS` >
 * config `tui.symbols` > `auto`.
 * @param options - optional env/config injection for deterministic tests
 * @returns the effective mode
 */
export function resolveSymbolMode(options: SymbolModeOptions = {},): SymbolMode {
  const env = options.env ?? process.env;
  const envMode = parseMode(env[SYMBOL_MODE_ENV],);
  if (envMode !== undefined) { return envMode; }
  const configMode = options.configMode ?? configuredMode;
  if (configMode !== undefined) { return configMode; }
  return "auto";
}

/**
 * Resolve the glyph tier for this process. Explicit env tier pins always win,
 * even on non-TTY streams. Auto output never picks `nerd` off a TTY: UTF-8
 * locales get `utf` and `C`/`POSIX`/unset locales fall back to `ascii`. On a
 * TTY `auto` selects `nerd` unless `NO_COLOR` is set.
 * @param options - optional env/config/TTY injection for deterministic tests
 * @returns the active glyph tier
 */
export function resolveSymbolTier(options: SymbolModeOptions = {},): SymbolTier {
  const env = options.env ?? process.env;
  const explicitTier = parseTier(env[SYMBOL_MODE_ENV],);
  if (explicitTier !== undefined) { return explicitTier; }
  const isTTY = options.isTTY ?? process.stdout.isTTY === true;
  if (!isTTY) { return localeSupportsUtf8(env,) ? "utf" : "ascii"; }
  const mode = resolveSymbolMode(options,);
  if (mode === "always") { return "nerd"; }
  if (mode === "never") { return "utf"; }
  return env.NO_COLOR ? "utf" : "nerd";
}

/** @returns a read-only view of one tier's raw table (used by width probes). */
export function symbolTable(tier: SymbolTier,): Readonly<SymbolTable> {
  return SYMBOL_TABLES[tier];
}

/**
 * Resolve one symbol, degrading per glyph through nerd → utf → ascii. An empty,
 * replacement-character or lone-surrogate value is skipped instead of emitted.
 * @param name - semantic symbol name
 * @param tier - active tier, or undefined to resolve for this process
 * @returns a renderable glyph string
 */
export function symbolFor(name: SymbolName, tier: SymbolTier = resolveSymbolTier(),): string {
  for (const candidateTier of TIER_FALLBACKS[tier]) {
    const value = SYMBOL_TABLES[candidateTier][name];
    if (isRenderable(value,)) { return value; }
  }

  // ASCII is a complete table, so this is unreachable for known names.
  return "";
}

/**
 * Resolve one symbol for the current runtime symbol tier.
 * @param name - semantic symbol name
 * @returns the active renderable glyph
 */
export function symbol(name: SymbolName,): string {
  return symbolFor(name, resolveSymbolTier(),);
}
