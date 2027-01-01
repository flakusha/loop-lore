#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 260
// Report-only pin coherence: bun.lock giwt commit vs installed node_modules/giwt
// provenance, plus optional local /home/flak/git-ai/giwt HEAD (informational).

import { existsSync, readFileSync, statSync, } from "node:fs";
import path from "node:path";

const PROJECT_ROOT = path.resolve(import.meta.dir, "..", "..",);
const LOCK_PATH = path.join(PROJECT_ROOT, "bun.lock",);
const NODE_MODULES_GIWT = path.join(PROJECT_ROOT, "node_modules", "giwt",);
const NODE_MODULES_GIWT_BUN_TAG = path.join(NODE_MODULES_GIWT, ".bun-tag",);
const LOCAL_GIWT_DIR = "/home/flak/git-ai/giwt";

export function extractLockGiwtCommit(lockText,) {
  const re = /"giwt"\s*:\s*\[\s*"giwt@github:[^#"]*#([0-9a-fA-F]+)"/m;
  const m = lockText.match(re,);
  return m ? m[1] : null;
}

export function parseInstalledBunTag(raw,) {
  const trimmed = String(raw,).trim();
  const m = trimmed.match(/^flakusha-giwt-([0-9a-fA-F]+)$/i,);
  if (m) { return { commit: m[1], raw: trimmed, }; }
  return { commit: null, raw: trimmed, };
}

export function readInstalledProvenanceCommitFromPath(bunTagPath,) {
  if (!existsSync(bunTagPath,)) {
    return null;
  }
  const raw = readFileSync(bunTagPath, "utf8",);
  return parseInstalledBunTag(raw,);
}

function gitRevParseShort(cwd,) {
  try {
    const proc = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD",], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    },);
    if (proc.exitCode !== 0) { return null; }
    return new TextDecoder().decode(proc.stdout,).trim();
  } catch {
    return null;
  }
}

export function checkGiwtPinCoherence({
  lockPath = LOCK_PATH,
  nodeModulesGiwtDir = NODE_MODULES_GIWT,
  bunTagPath = NODE_MODULES_GIWT_BUN_TAG,
  localGiwtDir = LOCAL_GIWT_DIR,
  includeLocalInfo = true,
} = {},) {
  const lines = [];
  const warnings = [];
  const errors = [];

  if (!existsSync(lockPath,)) {
    errors.push(`giwt-pin-check: bun.lock not found at ${lockPath}`,);
    return { ok: false, errors, warnings, lines, lockCommit: null, installedCommit: null, localHead: null, };
  }

  const lockText = readFileSync(lockPath, "utf8",);
  const lockCommit = extractLockGiwtCommit(lockText,);
  if (!lockCommit) {
    errors.push(
      'giwt-pin-check: could not find giwt github resolution in bun.lock (expected "giwt@github:...#<commit>")',
    );
    return { ok: false, errors, warnings, lines, lockCommit: null, installedCommit: null, localHead: null, };
  }
  lines.push(`bun.lock giwt resolved commit: ${lockCommit}`,);

  try {
    const st = statSync(nodeModulesGiwtDir,);
    if (!st.isDirectory()) {
      errors.push(
        `giwt-pin-check: install needed: node_modules/giwt exists but is not a directory (${nodeModulesGiwtDir})`,
      );
      return { ok: false, errors, warnings, lines, lockCommit, installedCommit: null, localHead: null, };
    }
  } catch {
    errors.push(
      "giwt-pin-check: install needed: node_modules/giwt not found (run `bun install`)",
    );
    return { ok: false, errors, warnings, lines, lockCommit, installedCommit: null, localHead: null, };
  }

  const installed = readInstalledProvenanceCommitFromPath(bunTagPath,);
  let installedCommit = null;
  if (installed && installed.commit === null) {
    lines.push(`node_modules/giwt provenance: unrecognized .bun-tag format (${installed.raw})`,);
    errors.push("giwt-pin-check: MISMATCH: unrecognized node_modules/giwt/.bun-tag format",);
    installedCommit = { raw: installed.raw, };
  } else if (installed && installed.commit) {
    installedCommit = installed.commit;
    lines.push(`node_modules/giwt provenance (.bun-tag): ${installed.commit}`,);
    if (installed.commit.toLowerCase() !== lockCommit.toLowerCase()) {
      errors.push("giwt-pin-check: MISMATCH between bun.lock and installed node_modules/giwt provenance",);
      errors.push(`  bun.lock expects:            ${lockCommit}`,);
      errors.push(`  node_modules/giwt reports:   ${installed.commit}`,);
      errors.push("Action: run `bun install` to reinstall from lock, or investigate unexpected local changes.",);
    }
  } else {
    lines.push("node_modules/giwt provenance: no .bun-tag found (cannot verify commit from installed files)",);
    warnings.push(
      "giwt-pin-check: warning: no .bun-tag in node_modules/giwt; cannot verify installed provenance matches lock commit",
    );
    errors.push("giwt-pin-check: cannot confirm pin coherence (missing installed provenance .bun-tag)",);
  }

  let localHead = null;
  if (includeLocalInfo) {
    try {
      const stLocal = statSync(localGiwtDir,);
      if (stLocal.isDirectory()) {
        const head = gitRevParseShort(localGiwtDir,);
        localHead = head;
        if (head) {
          lines.push(`local ${localGiwtDir} HEAD (informational): ${head}`,);
          if (lockCommit && head.toLowerCase() !== lockCommit.toLowerCase()) {
            lines.push(
              `  note: local HEAD differs from bun.lock expected commit (${lockCommit}) — informational only`,
            );
          }
        } else {
          lines.push(`local ${localGiwtDir}: present but not a git repo or HEAD unreadable (informational)`,);
        }
      }
    } catch {
      // not present, skip
    }
  }

  const ok = errors.length === 0;
  return { ok, errors, warnings, lines, lockCommit, installedCommit, localHead, };
}

function main() {
  const result = checkGiwtPinCoherence();
  for (const w of result.warnings) {
    console.warn(w,);
  }
  if (!result.ok) {
    for (const e of result.errors) {
      console.error(e,);
    }
    for (const l of result.lines) {
      console.error(`  ${l}`,);
    }
    process.exit(1,);
  }
  console.log("giwt-pin-check: OK (lock matches installed provenance)",);
  for (const l of result.lines) { console.log(`  ${l}`,); }
  process.exit(0,);
}

if (import.meta.main) {
  main();
}
