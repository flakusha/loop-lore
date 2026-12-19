// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Report whether the egui WASM bundle made it into a release artifact.
 *
 * The release runners provision a Rust toolchain and the wasm-bindgen CLI
 * (pinned to the workspace Cargo.lock), so the bundle is normally BUILT. It
 * is still optional: a missing toolchain, a failed CLI provisioning, or a
 * crate that does not compile makes `bun run build` skip the stage, and dist
 * then ships without dist/public/egui. The checksum manifest
 * (`SHA256SUMS.txt`) covers a dist that is silently missing a browser bundle,
 * which reads as intentional — so name it.
 *
 * The witness file is `app_bg.wasm`: that is what wasm-bindgen emits with
 * `--target web`, what the /egui page loads, and what the freshness stamp
 * hashes (src/build/egui-artifact.ts).
 *
 * Never fail. Exit is always 0.
 *
 * Prints `egui_present=true|false` on the last line for step-output use.
 */
import { existsSync, } from "node:fs";
import path from "node:path";
import { argument, object, runScript, string, withDefault, } from "../../src/cli/parser";

const projectRoot = path.resolve(import.meta.dirname, "..", "..",);
// Keep "never fail" and the fixed last stdout line: help reaches the generated
// help, junk flags are ignored, and at most one positional survives parsing.
const argv = process.argv.slice(2,);
const args = argv.includes("--help",)
  ? ["--help",]
  : argv.filter((arg,) => !arg.startsWith("-",)).slice(0, 1,);
const { dist, } = runScript(
  object({ dist: withDefault(argument(string(),), "dist",), },),
  {
    args,
    programName: "egui-release-warn",
    brief: "Report whether the egui WASM bundle made it into a release artifact.",
    help: "option",
    errorExitCode: 0,
  },
);
const distDir = path.resolve(projectRoot, dist,);
const bundle = path.join(distDir, "public", "egui", "app_bg.wasm",);
const present = existsSync(bundle,);

if (present) {
  console.log(`egui WASM bundle present: ${path.relative(projectRoot, bundle,)}`,);
} else {
  const rel = path.relative(projectRoot, path.join(distDir, "public", "egui",),);
  const msg = `egui WASM bundle OMITTED from this release: ${rel} does not exist. ` +
    `build:egui skipped — no Rust toolchain or no wasm-bindgen CLI on the ` +
    `runner, or the crate did not compile — so dist ships without the egui ` +
    `browser frontend and the checksum manifest covers it as-is. See the run ` +
    `log for the reason (scripts/build-egui-wasm.ts).`;
  console.warn(`WARNING: ${msg}`,);
  console.log(`::warning::${msg}`,);
}

console.log(`egui_present=${present}`,);
