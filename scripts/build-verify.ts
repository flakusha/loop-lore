// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Build identity verifier — recomputes the local build hash and (optionally)
 * compares it against the value served by a remote instance at
 * `/.well-known/loop-lore/build-id`.
 *
 * Usage:
 *   bun run build:verify                       # print local buildHash
 *   bun run build:verify --url <origin>        # print local, then fetch + diff remote
 *   bun run build:verify --url <origin> --admin # also fetch /api/admin/build-id
 *                                              #   (requires admin auth in env:
 *                                              #   BUILD_VERIFY_ADMIN_TOKEN)
 *
 * Exit code:
 *   0  — local computed, remote (if requested) matches local, egui not stale
 *   1  — remote (if requested) does NOT match local, OR the egui wasm on disk is
 *        stale (a bundle that exists but was not built from the current Rust
 *        sources - the case a source-hash-only check cannot see)
 *   2  — script/network error (printed to stderr)
 *
 * An ABSENT egui bundle is not an error: no Rust toolchain is a supported
 * state and the app build degrades with it. Only an existing bundle that
 * disagrees with its stamp is a failure.
 */
import { safeResponseJson, } from "@loop-lore/core/utils/safe-json";
import { computeBuildIdentity, } from "../src/build/identity";
import { flag, object, option, optional, runScript, string, withDefault, } from "../src/cli/parser";

function parseArgs() {
  const parser = object({
    url: optional(option("--url", string(),),),
    admin: withDefault(flag("--admin",), false,),
  },);

  return runScript(parser, {
    programName: "build:verify",
    brief: "Recompute the local build hash and optionally compare it with a remote instance.",
    examples:
      "build:verify                          # print local buildHash\n  build:verify --url <origin>           # print local, then fetch + diff remote\n  build:verify --url <origin> --admin   # also fetch /api/admin/build-id",
    help: "option",
  },);
}

async function fetchRemote(origin: string, path: string, adminToken?: string,): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { accept: "application/json", };
  if (adminToken) { headers.authorization = `Bearer ${adminToken}`; }
  const res = await fetch(`${origin.replace(/\/$/, "",)}${path}`, { headers, },);
  if (!res.ok) {
    throw new Error(`fetch ${path} → HTTP ${res.status}`,);
  }
  const parsedJson: unknown = await safeResponseJson(res,);
  if (parsedJson === null) { throw new Error("Malformed JSON response",); }
  return parsedJson as Record<string, unknown>;
}

async function main(): Promise<number> {
  const args = parseArgs();
  const local = await computeBuildIdentity({ force: true, },);

  process.stdout.write(`local buildHash:    ${local.buildHash}\n`,);
  process.stdout.write(`local buildHashShort: ${local.buildHashShort}\n`,);
  process.stdout.write(`local gitHead:      ${local.gitHead || "(none)"}\n`,);
  process.stdout.write(`local builtAt:      ${local.builtAt}\n`,);
  process.stdout.write(`local egui:          ${local.egui.status} — ${local.egui.detail}\n`,);
  if (local.egui.status === "stale") {
    process.stderr.write(
      `STALE egui artifact: ${local.egui.detail}\n` +
        `  stamp rustSourceHash:    ${local.egui.stamp?.rustSourceHash ?? "(none)"}\n` +
        `  current rustSourceHash: ${local.egui.rustSourceHash}\n`,
    );
  }

  if (!args.url) { return local.egui.status === "stale" ? 1 : 0; }

  let remote: Record<string, unknown>;
  try {
    remote = await fetchRemote(args.url, "/.well-known/loop-lore/build-id",);
  } catch (err) {
    process.stderr.write(`remote fetch failed: ${(err as Error).message}\n`,);
    return 2;
  }

  const remoteBuildHash = typeof remote.buildHash === "string" ? remote.buildHash : "";
  process.stdout.write(`remote buildHash:   ${remoteBuildHash}\n`,);

  if (args.admin) {
    const token = process.env.BUILD_VERIFY_ADMIN_TOKEN;
    if (!token) {
      process.stderr.write("--admin requires BUILD_VERIFY_ADMIN_TOKEN\n",);
      return 2;
    }
    try {
      const admin = await fetchRemote(args.url, "/api/admin/build-id", token,);
      process.stdout.write(`remote manifestHash: ${admin.manifestHash}\n`,);
      process.stdout.write(`remote sourceTreeHash: ${admin.sourceTreeHash}\n`,);
    } catch (err) {
      process.stderr.write(`admin fetch failed: ${(err as Error).message}\n`,);
      return 2;
    }
  }

  if (remoteBuildHash !== local.buildHash) {
    process.stderr.write("MISMATCH: remote buildHash does not match local\n",);
    return 1;
  }
  process.stdout.write("OK: remote buildHash matches local\n",);
  return local.egui.status === "stale" ? 1 : 0;
}

await main().then(
  (code,) => process.exit(code,),
  (err: unknown,) => {
    process.stderr.write(`verify failed: ${(err as Error).message}\n`,);
    process.exit(2,);
  },
);
