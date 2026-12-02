#!/usr/bin/env bun
// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Idempotent installer for the `lolo` CLI symlink on PATH.
 *
 * Creates (or refreshes) a symlink at ~/.local/bin/lolo (or the
 * per-platform equivalent on Windows) pointing at bin/lolo.ts. Safe to
 * re-run: an existing correct link is left alone, a stale/wrong one is
 * replaced.
 */

import { existsSync, mkdirSync, readlinkSync, symlinkSync, unlinkSync, } from "node:fs";
import { homedir, } from "node:os";
import { dirname, join, resolve, } from "node:path";

const TARGET = resolve(process.cwd(), "bin", "lolo.ts",);

function linkDir(): string {
  if (process.platform === "win32") {
    return join(process.env.USERPROFILE ?? homedir(), ".local", "bin",);
  }
  return join(homedir(), ".local", "bin",);
}

const dir = linkDir();
const link = join(dir, process.platform === "win32" ? "lolo.cmd" : "lolo",);

mkdirSync(dir, { recursive: true, },);

if (existsSync(link,)) {
  try {
    if (readlinkSync(link,) === TARGET) {
      console.log(`lolo link already correct: ${link} -> ${TARGET}`,);
      process.exit(0,);
    }
  } catch {
    // not a symlink (regular file) — fall through to replace
  }
  unlinkSync(link,);
}

symlinkSync(TARGET, link,);
console.log(`created ${link} -> ${TARGET}`,);
console.log("ensure ~/.local/bin is on PATH; re-run to refresh.",);
