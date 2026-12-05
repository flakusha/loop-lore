// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { expect, test, } from "bun:test";
import {
  canonicalConfigKeys,
  checkConfigSurface,
  type ConfigSurfaceManifest,
  loadManifest,
  type SurfaceEntry,
} from "./config-surface";

/** Fully classified row; tests override one field at a time. */
function entry(overrides: Partial<SurfaceEntry> = {},): SurfaceEntry {
  return {
    source: "schema",
    web: "supported",
    tui: "not_applicable",
    egui: "deferred",
    harness: "not_applicable",
    reason: "test reason",
    owner: "test-owner",
    ...overrides,
  };
}

function manifest(keys: Record<string, SurfaceEntry>,): ConfigSurfaceManifest {
  return { version: 1, keys, };
}

test("a canonical key with no manifest row fails", () => {
  const problems = checkConfigSurface(["server",], manifest({},),);
  expect(problems.some((p,) => p.includes("unclassified key: server",)),).toBe(true,);
});

test("a manifest row for a removed key fails as stale", () => {
  const problems = checkConfigSurface([], manifest({ ghost: entry(), },),);
  expect(problems.some((p,) => p.includes("stale manifest entry: ghost",)),).toBe(true,);
});

test("a deferred row without an owner fails", () => {
  const problems = checkConfigSurface(
    ["server",],
    manifest({ server: entry({ owner: undefined, },), },),
  );
  expect(problems.some((p,) => p.includes("requires a reason and owner",)),).toBe(true,);
});

test("the committed manifest classifies every current key", () => {
  expect(checkConfigSurface(canonicalConfigKeys(), loadManifest(),),).toEqual([],);
});
