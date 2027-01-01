// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure parsing for the parallel check runner's gate-filter flags. Split from
 * context.mjs so the flag contract can be tested without spawning the runner
 * or pushing that file past its line budget.
 *
 * `--gates=<csv>` runs ONLY the named checks (whitelist).
 * `--skip-gates=<csv>` runs every check EXCEPT the named ones (inverse).
 * Names match verbatim after trimming whitespace; unknown names are rejected
 * later by filter.mjs against the live registry. Both the space form
 * (`--gates a,b`) and the equals form (`--gates=a,b`) are accepted; reading
 * only the space form made `--gates=bogus` a silent no-op that ran the WHOLE
 * suite. A flag with NO value at all - bare trailing `--gates`, or `--gates=`
 * - is a usage error: the alternative is silently running every gate. A blank
 * SPACE-form token still means "no filter" (documented defensive behaviour).
 *
 * CHECK_DEFAULT_SKIP_GATES supplies a skip list ONLY when neither CLI flag is
 * present. package.json's `check` script uses it for the historical browser
 * baseline skip, so appending `--gates`/`--skip-gates` to `bun run check` is
 * never shadowed by a baked-in argv flag. Explicit flags always win; supplying
 * BOTH explicitly reports a usage error. `fail` receives a complete message;
 * callers decide how to surface it (module init exits 2, tests collect it).
 */
export function parseGateFlags(argv, env, fail,) {
  const csv = (raw,) =>
    raw.split(",",).map((s,) => s.trim()).filter(
      (s,) => s.length > 0,
    );
  const present = (flag,) =>
    argv.some(
      (a,) => a === flag || a.startsWith(`${flag}=`,),
    );
  const readFlag = (flag,) => {
    const arg = argv.find((a,) => a === flag || a.startsWith(`${flag}=`,));
    if (arg === undefined) { return null; }
    // Equals form carries its own value; space form takes the next argv token.
    const eq = arg.indexOf("=",);
    const raw = eq === -1 ? argv[argv.indexOf(arg,) + 1] : arg.slice(eq + 1,);
    if (raw === undefined || (eq !== -1 && raw === "")) {
      fail(`error: ${flag} requires a comma-separated list of gate names`,);
      return null;
    }
    if (raw.trim() === "") { return null; }
    return csv(raw,);
  };
  const gates = readFlag("--gates",);
  const cliSkip = readFlag("--skip-gates",);
  if (gates && cliSkip) {
    fail("error: --gates and --skip-gates are mutually exclusive",);
  }
  if (cliSkip !== null) { return { gates, skipGates: cliSkip, }; }
  // Inert whenever a caller supplied either flag, even a blank space-form
  // value: the CLI is the source of truth for that run.
  if (present("--gates",) || present("--skip-gates",)) {
    return { gates, skipGates: null, };
  }
  const fallback = env.CHECK_DEFAULT_SKIP_GATES;
  return {
    gates,
    skipGates: !fallback || fallback.trim() === "" ? null : csv(fallback,),
  };
}
