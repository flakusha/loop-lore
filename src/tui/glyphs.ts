// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI glyph sets: Nerd Font icons, UTF-8 box/icon glyphs, and a plain ASCII
 * fallback. Resolution is per glyph: a set that omits or cannot render a key
 * degrades to the next set (nerd → utf8 → ascii) instead of emitting tofu.
 */

/** Semantic glyph keys used by the pi-tui surfaces. */
export type GlyphKey =
  | "topLeft"
  | "topRight"
  | "bottomLeft"
  | "bottomRight"
  | "horizontal"
  | "vertical"
  | "arrowLeft"
  | "arrowRight"
  | "pointer"
  | "bullet"
  | "warning"
  | "success"
  | "failure"
  | "separator";

/** Selectable glyph sets. */
export type GlyphSetName = "nerd" | "utf8" | "ascii";

type GlyphTable = Partial<Record<GlyphKey, string>>;

const UTF8_GLYPHS: Record<GlyphKey, string> = {
  topLeft: "┌",
  topRight: "┐",
  bottomLeft: "└",
  bottomRight: "┘",
  horizontal: "─",
  vertical: "│",
  arrowLeft: "←",
  arrowRight: "→",
  pointer: "▸",
  bullet: "•",
  warning: "⚠",
  success: "✔",
  failure: "✘",
  separator: "·",
};

const ASCII_GLYPHS: Record<GlyphKey, string> = {
  topLeft: "+",
  topRight: "+",
  bottomLeft: "+",
  bottomRight: "+",
  horizontal: "-",
  vertical: "|",
  arrowLeft: "<-",
  arrowRight: "->",
  pointer: ">",
  bullet: "*",
  warning: "!",
  success: "+",
  failure: "x",
  separator: "|",
};

/** Nerd Fonts patch Font Awesome glyphs into the private use area; frame rules stay UTF-8. */
const NERD_GLYPHS: GlyphTable = {
  arrowLeft: "\uF060",
  arrowRight: "\uF061",
  pointer: "\uF054",
  bullet: "\uF111",
  warning: "\uF071",
  success: "\uF00C",
  failure: "\uF00D",
};

const GLYPH_SETS: Record<GlyphSetName, GlyphTable> = {
  nerd: NERD_GLYPHS,
  utf8: UTF8_GLYPHS,
  ascii: ASCII_GLYPHS,
};

const FALLBACK_CHAINS: Record<GlyphSetName, readonly GlyphSetName[]> = {
  nerd: ["nerd", "utf8", "ascii",],
  utf8: ["utf8", "ascii",],
  ascii: ["ascii",],
};

/** Env override for the glyph set: `nerd`, `utf8`, or `ascii`. */
export const GLYPH_SET_ENV = "LOOP_LORE_TUI_GLYPHS";

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function isRenderable(value: unknown,): value is string {
  return typeof value === "string" && value.length > 0 && !value.includes("\uFFFD",) &&
    !LONE_SURROGATE.test(value,);
}

/**
 * Parse an explicit glyph-set override.
 * @param raw - env value
 * @returns the selected set, or undefined when the value is unset or unknown
 */
export function parseGlyphSet(raw: string | undefined,): GlyphSetName | undefined {
  const normalized = raw?.trim().toLowerCase().replaceAll("_", "-",);
  switch (normalized) {
    case "nerd":
    case "nerd-font":
    case "nerdfont":
      return "nerd";
    case "utf8":
    case "utf-8":
    case "unicode":
      return "utf8";
    case "ascii":
    case "plain":
    case "plain-ascii":
      return "ascii";
    default:
      return undefined;
  }
}

/**
 * Pick the glyph set for this process. Explicit env override wins; the repo
 * has no terminal/font capability probe, so the default is UTF-8.
 * @param env - environment to read the override from
 * @returns the active glyph set
 */
export function detectGlyphSet(env: Record<string, string | undefined> = process.env,): GlyphSetName {
  return parseGlyphSet(env[GLYPH_SET_ENV],) ?? "utf8";
}

/**
 * Resolve one glyph in a set, degrading per glyph through nerd → utf8 → ascii.
 * Never returns undefined, a replacement char, or a lone surrogate.
 * @param set - requested glyph set
 * @param key - semantic glyph key
 * @returns a renderable glyph string, ASCII when every other set fails
 */
export function resolveGlyph(set: GlyphSetName, key: GlyphKey,): string {
  const chain = FALLBACK_CHAINS[set] ?? FALLBACK_CHAINS.utf8;
  for (const candidate of chain) {
    const value = GLYPH_SETS[candidate]?.[key];
    if (isRenderable(value,)) { return value; }
  }

  const fallback = GLYPH_SETS.ascii[key];
  return isRenderable(fallback,) ? fallback : "";
}

/**
 * Resolve one glyph for the currently detected set.
 * @param key - semantic glyph key
 * @returns the active renderable glyph
 */
export function glyph(key: GlyphKey,): string {
  return resolveGlyph(detectGlyphSet(), key,);
}
