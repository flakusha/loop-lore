// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { expect, test, } from "bun:test";
import { LOCAL_INFERENCE_OPTIN_KEY, } from "../../src/frontend/alpine/local-inference";
import { EGUI_CONTEXT_KEY, } from "../../src/frontend/egui-bridge";
import {
  HARNESS_SETTINGS_ACKS_KEY,
  HARNESS_SETTINGS_ENABLED_KEY,
} from "../../src/integrations/harness/admin-settings";
import { SettingsUpdateAllowedKeys, } from "../../src/validation/schemas/settings";
import {
  canonicalConfigKeys,
  checkConfigSurface,
  type ConfigSurfaceTable,
  deriveConfigSurface,
  type SurfaceEntry,
} from "./config-surface";

const KEYS = canonicalConfigKeys();
const SURFACE = deriveConfigSurface();

function withEntry(key: string, overrides: Partial<SurfaceEntry>,): ConfigSurfaceTable {
  return {
    version: 1,
    keys: { ...SURFACE.keys, [key]: { ...SURFACE.keys[key]!, ...overrides, }, },
  };
}

function hasProblem(problems: string[], needle: string,): boolean {
  return problems.some((problem,) => problem.includes(needle,));
}

test("the derived table classifies every canonical key with no problems", () => {
  expect(Object.keys(SURFACE.keys,).length,).toBe(KEYS.length,);
  expect(checkConfigSurface(KEYS, SURFACE,),).toEqual([],);
});

test("web dispositions follow catalog editability", () => {
  expect(SURFACE.keys["generation.autorouteScenario"]?.web,).toBe("supported",);
  expect(SURFACE.keys.server?.web,).toBe("read_only",);
  expect(SURFACE.keys.theme?.web,).toBe("supported",);
});

test("API-only settings carry explicit reviewed dispositions", () => {
  for (const key of ["customInstructions", "comfyUiModels",]) {
    const entry = SURFACE.keys[key];
    expect(entry?.web,).toBe("api_only",);
    expect(entry?.reason?.trim().length,).toBeGreaterThan(0,);
    expect(entry?.owner,).toBe("web-frontend",);
  }
});

test("an unclassified API-only allowlist key fails closed", () => {
  for (const key of ["customInstructions", "comfyUiModels",]) {
    const keys = Object.fromEntries(Object.entries(SURFACE.keys,).filter(([entryKey,],) => entryKey !== key),);
    const problems = checkConfigSurface(KEYS, { version: 1, keys, },);
    expect(hasProblem(problems, `unclassified key: ${key}`,),).toBe(true,);
  }
});

test("tui dispositions follow config.tui.* consumption", () => {
  expect(SURFACE.keys["tui.sendTimeoutMs"]?.tui,).toBe("supported",);
  expect(SURFACE.keys["server.port"]?.tui,).toBe("not_applicable",);
  expect(SURFACE.keys.harness?.tui,).toBe("read_only",);
});

test("harness overrides are supported while file-only config is read-only", () => {
  expect(SURFACE.keys[HARNESS_SETTINGS_ENABLED_KEY]?.harness,).toBe("supported",);
  expect(SURFACE.keys[HARNESS_SETTINGS_ACKS_KEY]?.harness,).toBe("supported",);
  expect(SURFACE.keys["harness.acp"]?.harness,).toBe("read_only",);
});

test("egui handoff and inference opt-in stay browser-local", () => {
  expect(SURFACE.keys[EGUI_CONTEXT_KEY]?.source,).toBe("local",);
  expect(SURFACE.keys[EGUI_CONTEXT_KEY]?.web,).toBe("local_only",);
  expect(SURFACE.keys[EGUI_CONTEXT_KEY]?.egui,).toBe("local_only",);
  expect(SURFACE.keys.localInferenceOptIn?.source,).toBe("local",);
  expect(SURFACE.keys.localInferenceOptIn?.reason,).toContain(LOCAL_INFERENCE_OPTIN_KEY,);
  expect(SettingsUpdateAllowedKeys,).not.toContain(EGUI_CONTEXT_KEY,);
  expect(SettingsUpdateAllowedKeys,).not.toContain("localInferenceOptIn",);
  expect(SettingsUpdateAllowedKeys,).not.toContain(LOCAL_INFERENCE_OPTIN_KEY,);
});

test("a new canonical key fails closed as unclassified", () => {
  const problems = checkConfigSurface([...KEYS, "generation.brandNewKey",], SURFACE,);
  expect(hasProblem(problems, "unclassified key: generation.brandNewKey",),).toBe(true,);
});

test("an entry with no canonical source fails closed as stale", () => {
  const stale: ConfigSurfaceTable = {
    version: 1,
    keys: { ...SURFACE.keys, ghost: SURFACE.keys.server!, },
  };
  expect(hasProblem(checkConfigSurface(KEYS, stale,), "stale derived entry: ghost",),).toBe(true,);
});

test("an invalid disposition fails closed", () => {
  const invalid = withEntry("server", { web: "bogus" as SurfaceEntry["web"], },);
  expect(hasProblem(checkConfigSurface(KEYS, invalid,), "server.web: invalid disposition bogus",),).toBe(true,);
});

test("a rationale-required disposition without rationale fails closed", () => {
  const missing = withEntry("server", {
    web: "not_applicable",
    reason: undefined,
    owner: undefined,
  },);
  expect(hasProblem(checkConfigSurface(KEYS, missing,), "server.web: not_applicable requires a reason and owner",),)
    .toBe(true,);
});

test("an api_only disposition without reason or owner fails closed", () => {
  const missing = withEntry("customInstructions", {
    web: "api_only",
    reason: undefined,
    owner: undefined,
  },);
  expect(
    hasProblem(checkConfigSurface(KEYS, missing,), "customInstructions.web: api_only requires a reason and owner",),
  ).toBe(true,);
});

test("a local-only declaration for a server key fails closed", () => {
  const collision = withEntry("server.port", { source: "local", },);
  expect(hasProblem(checkConfigSurface(KEYS, collision,), "server.port: local-only key is server config",),).toBe(
    true,
  );
});

test("tui.sessionToken is config-only on every UI surface", () => {
  const entry = SURFACE.keys["tui.sessionToken"];
  expect(entry,).toBeDefined();
  expect([entry!.web, entry!.tui, entry!.egui, entry!.harness,],).toEqual([
    "not_applicable",
    "not_applicable",
    "not_applicable",
    "not_applicable",
  ],);
});

test("a manifest row carrying a value-shaped field is rejected", () => {
  const leaky = withEntry("tui.sessionToken", { value: "SENTINEL-VALUE", } as unknown as Partial<SurfaceEntry>,);
  expect(hasProblem(checkConfigSurface(KEYS, leaky,), "must not carry a value",),).toBe(true,);
});
