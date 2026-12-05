#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The check-gate registry as machine-readable JSON.
 *
 * Every gate DECLARED in the registry (`checks` in gate-table.mjs), with its
 * posture: blocking (a failure fails the run) vs advisory (a failure is
 * reported but does not fail the run), and whether a feature profile may
 * skip it.
 *
 * The list is DERIVED from the registry itself (`checks`, `ADVISORY_GATES`,
 * `PROFILE_SKIPPABLE_GATES` in gate-table.mjs) — there is no second copy of
 * the gate names to drift. Gates the runner registers at RUN time (the test
 * chunk gates, jscpd ratchet, weave - damage scan) are not declared here and
 * therefore not listed; see scripts/check/parallel/gates.mjs for those.
 *
 * Usage:
 *   bun run scripts/check/parallel/gate-manifest.mjs
 *
 * Output: one JSON object on stdout, entries sorted by gate name so two runs
 * are byte-identical.
 */

import { ADVISORY_GATES, checks, PROFILE_SKIPPABLE_GATES, } from "./gate-table.mjs";

/**
 * Build the manifest entries from the live registry.
 * @returns {{ name: string, blocking: boolean, profileSkippable: boolean }[]}
 */
export function gateManifest() {
  return Object.keys(checks,)
    .sort()
    .map((name,) => ({
      name,
      blocking: !ADVISORY_GATES.has(name,),
      profileSkippable: PROFILE_SKIPPABLE_GATES.has(name,),
    }));
}

if (import.meta.main) {
  process.stdout.write(`${JSON.stringify({ gates: gateManifest(), }, null, 2,)}\n`,);
}
