// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Plugins config section tests: PluginsSection defaults/overrides, the
 * pluginsMeta metadata contract, and validation rejections. Pure — no DB, no env.
 */
import { describe, expect, test, } from "bun:test";
import { createConfigSchema, } from "../schema-class";
import { jsonSchema, } from "../schema-class/json-schema";
import { validate, } from "../schema-class/validate";
import type { Config, } from "../schema/config";
import { PLUGINS_DEFAULTS, pluginsMeta, PluginsSection, resolvePluginsConfig, } from "./plugins";

describe("PluginsSection", () => {
  test("defaults hold and equal PLUGINS_DEFAULTS when constructed without overrides", () => {
    expect({ ...new PluginsSection(), },).toEqual(PLUGINS_DEFAULTS,);
  });

  test("absent roots default to empty (loader keeps its hardcoded defaults)", () => {
    expect(PLUGINS_DEFAULTS.roots,).toEqual([],);
    expect(resolvePluginsConfig(undefined,),).toEqual({ roots: [], },);
  });

  test("constructor overrides merge over the defaults", () => {
    const section = new PluginsSection({ roots: ["/srv/plugins-extra",], },);
    expect(section.roots,).toEqual(["/srv/plugins-extra",],);
  });

  test("defaults are valid against the config validator", () => {
    const config = createConfigSchema().defaults;
    expect(() => validate(config,)).not.toThrow();
  });

  test("resolvePluginsConfig fills only the missing knobs", () => {
    expect(resolvePluginsConfig({ roots: ["plugins/extra",], },),).toEqual({ roots: ["plugins/extra",], },);
  });
});

describe("pluginsMeta", () => {
  test("documents exactly the PLUGINS_DEFAULTS keys — no key missing, no extra", () => {
    expect(Object.keys(pluginsMeta.properties,),).toEqual(Object.keys(PLUGINS_DEFAULTS,),);
  });

  test("every documented key parses: each property default equals the PLUGINS_DEFAULTS value", () => {
    for (const [key, value,] of Object.entries(PLUGINS_DEFAULTS,)) {
      const prop = pluginsMeta.properties[key as keyof typeof PLUGINS_DEFAULTS];
      expect(prop,).toBeDefined();
      expect(prop.default,).toBe(value,);
    }
  });

  test("required keys are a subset of the documented properties", () => {
    for (const key of pluginsMeta.required) {
      expect(pluginsMeta.properties[key as keyof typeof PLUGINS_DEFAULTS],).toBeDefined();
    }
  });

  test("the whole-config JSON schema exposes the plugins section", () => {
    const props = jsonSchema().properties as Record<string, unknown>;
    expect(props.plugins,).toEqual(pluginsMeta,);
  });
});

describe("plugins section validation", () => {
  /** A fresh config with plugins.roots replaced. */
  function pluginsConfig(roots: unknown,): Config {
    const config = createConfigSchema();
    config.plugins = { roots, } as NonNullable<Config["plugins"]>;
    return config;
  }

  test("non-empty string roots pass", () => {
    expect(() => validate(pluginsConfig(["/srv/plugins-extra", "plugins/extra",],),)).not.toThrow();
  });

  test("absent section passes", () => {
    const { plugins: _absent, ...config } = createConfigSchema();
    expect(_absent,).toBeDefined();
    expect(() => validate(config,)).not.toThrow();
  });

  test("empty or non-string roots are rejected with the section error", () => {
    expect(() => validate(pluginsConfig(["",],),)).toThrow("Invalid plugins.roots:",);
    expect(() => validate(pluginsConfig([42,],),)).toThrow("Invalid plugins.roots:",);
    expect(() => validate(pluginsConfig("plugins/extra",),)).toThrow("Invalid plugins.roots:",);
  });
});
