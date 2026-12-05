// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The per-instance TUI log path and its eager bootstrap. Shared by the TUI
 * start seam and the startup checks so both report the same file.
 */
import { closeSync, mkdirSync, openSync, } from "node:fs";
import path from "node:path";
import type { ServerBind, } from "../config/state-dir";
import { resolveInstanceDir, } from "../config/state-dir";

/**
 * Where this instance's TUI structured log is written. Lazy so the effective
 * server bind is honoured.
 * @param server - resolved server bind, when the caller has one
 * @returns absolute path to this instance's TUI log
 */
export function tuiLogPath(server?: ServerBind,): string {
  return path.join(resolveInstanceDir(process.env, server,), "logs", "tui.jsonl",);
}

/**
 * Create the log directory and an empty JSONL file before the logger exists.
 * A normal TUI start emits nothing at warn level, so the lazy file transport
 * would never create the file. Failures are swallowed: startup checks report
 * the missing path, and logging must never crash the TUI.
 * @param server - resolved server bind, when the caller has one
 */
export function ensureTuiLogFile(server?: ServerBind,): void {
  const logPath = tuiLogPath(server,);
  try {
    mkdirSync(path.dirname(logPath,), { recursive: true, mode: 0o700, },);
    closeSync(openSync(logPath, "a", 0o600,),);
  } catch {
    // Startup checks report the missing path; logging never crashes the TUI.
  }
}
