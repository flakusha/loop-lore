// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The gate manifest must stay a faithful projection of the registry: every
 * gate present, no duplicates, and the blocking / profile-skippable posture
 * derived from the registry sets — never hand-maintained alongside them.
 */

import { describe, expect, test, } from "bun:test";
import { join, } from "node:path";
import { gateManifest, } from "./gate-manifest.mjs";
import { ADVISORY_GATES, checks, PROFILE_SKIPPABLE_GATES, } from "./gate-table.mjs";

const SCRIPT = join(import.meta.dir, "gate-manifest.mjs",);

describe("gate manifest", () => {
  test("lists every gate in the registry exactly once", () => {
    const entries = gateManifest();
    expect(entries.length,).toBe(Object.keys(checks,).length,);

    const names = entries.map((entry,) => entry.name);
    expect(new Set(names,).size,).toBe(names.length,);
    expect([...names,].sort(),).toEqual(Object.keys(checks,).sort(),);
  });

  test("advisory gates are not blocking", () => {
    for (const entry of gateManifest()) {
      if (ADVISORY_GATES.has(entry.name,)) {
        expect(entry.blocking,).toBe(false,);
      } else {
        expect(entry.blocking,).toBe(true,);
      }
    }
  });

  test("the profile-skippable gate is flagged", () => {
    const entries = gateManifest();
    const browser = entries.find((entry,) => entry.name === "e2e - browser (baseline)");
    expect(browser,).toBeDefined();
    expect(browser?.profileSkippable,).toBe(true,);

    for (const entry of entries) {
      expect(entry.profileSkippable,).toBe(PROFILE_SKIPPABLE_GATES.has(entry.name,),);
    }
  });

  test("the script prints parseable JSON that is identical across two runs", () => {
    const first = Bun.spawnSync(["bun", SCRIPT,],);
    const second = Bun.spawnSync(["bun", SCRIPT,],);
    expect(first.exitCode,).toBe(0,);
    expect(second.exitCode,).toBe(0,);
    expect(first.stdout.toString(),).toBe(second.stdout.toString(),);

    const parsed = JSON.parse(first.stdout.toString(),) as { gates: { name: string }[] };
    expect(parsed.gates.length,).toBe(Object.keys(checks,).length,);
  });
});
