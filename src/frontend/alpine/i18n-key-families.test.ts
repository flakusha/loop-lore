// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Template-literal i18n key-family membership tests (report-only gap
 * coverage): the static-key gate is blind to `t(`prefix.${value}`)` sites,
 * so each family's legal expansions (from its driving enum/union) are
 * asserted against the real en.json catalog here.
 */
import { expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { HARNESS_USAGE_CLASSES, } from "../../integrations/harness/provider-tos";
import { CONDITION_ICONS, } from "../effects/overlays";
import { WIZARD_STEPS, } from "./world-create-wizard";

const catalog = JSON.parse(
  readFileSync(join(import.meta.dir, "../../public/locales/en.json",), "utf8",),
) as Record<string, unknown>;

/** Resolve a dotted catalog key against the nested en.json tree. */
function localeValue(key: string,): unknown {
  let node: unknown = catalog;
  for (const segment of key.split(".",)) {
    if (node === null || typeof node !== "object") { return undefined; }
    node = (node as Record<string, unknown>)[segment];
  }

  return node;
}

test("harness.usage.<class> keys cover every HARNESS_USAGE_CLASS", () => {
  for (const cls of HARNESS_USAGE_CLASSES) {
    expect(localeValue(`harness.usage.${cls}`,), `harness.usage.${cls}`,).toBeTruthy();
  }
});

test("characterSources.health.<state> keys cover every health union member", () => {
  // Driving union: CharacterSourceHealth in character-sources-helpers.ts.
  const healthStates = ["ok", "rate_limited", "blocked", "needs_key",] as const;
  for (const state of healthStates) {
    expect(
      localeValue(`characterSources.health.${state}`,),
      `characterSources.health.${state}`,
    ).toBeTruthy();
  }
});

test("worlds.wizardStep<Step> keys cover every WIZARD_STEPS entry", () => {
  for (const id of WIZARD_STEPS) {
    const key = `worlds.wizardStep${id.charAt(0,).toUpperCase()}${id.slice(1,)}`;
    expect(localeValue(key,), key,).toBeTruthy();
  }
});

test("effects.conditions.<key> keys cover every CONDITION_ICONS entry", () => {
  for (const entry of CONDITION_ICONS) {
    expect(localeValue(`effects.conditions.${entry.key}`,), `effects.conditions.${entry.key}`,)
      .toBeTruthy();
  }
});
