// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/plugins.ts — Plugin scan-roots config section
// Absent/empty `roots` preserves the loader's hardcoded defaults
// (plugins/core, plugins/community, plugins/local). Configured roots are
// scanned in addition, with the `local` origin.

export const PLUGINS_DEFAULTS = {
  roots: [] as string[],
};

/** */
export class PluginsSection {
  roots = [...PLUGINS_DEFAULTS.roots,];

  /**
   * @param overrides
   */
  constructor(overrides?: Partial<PluginsSection>,) {
    Object.assign(this, overrides,);
  }
}

export type PluginsConfig = PluginsSection;

/**
 * Merge a (possibly partial) plugins section over the defaults.
 * @param plugins - the config plugins section, when present
 * @returns every plugins knob with defaults filled in
 */
export function resolvePluginsConfig(
  plugins: Partial<PluginsConfig> | undefined,
): { roots: string[] } {
  return { roots: plugins?.roots ?? [...PLUGINS_DEFAULTS.roots,], };
}

export const pluginsMeta = {
  type: "object" as const,
  description: "Plugin loader configuration",
  properties: {
    roots: {
      type: "array",
      items: { type: "string", },
      default: PLUGINS_DEFAULTS.roots,
      description:
        "Additional plugin scan roots, scanned after the built-in defaults with the `local` origin. Absolute paths are used as-is; relative paths resolve from the repo root. Empty/absent keeps only the defaults.",
    },
  },
  required: [] as const,
};
