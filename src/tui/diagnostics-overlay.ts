// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Read-only local diagnostics/log view embedded in F7 settings. No server calls. */

import { renderFramed, } from "./frame";
import { detectTerminalImageSupport, formatTerminalImageDetection, } from "./image-protocol";
import { escapeMarkup, } from "./markup";
import type { Component, Focusable, } from "./pi";

/** Snapshot of local runtime/config state (no secrets). */
export interface TuiDiagnosticsSnapshot {
  tuiLogPath: string;
  tuiLogExists: boolean;
  tuiLogSizeBytes?: number;
  tuiLogMtime?: string;
  instanceDir?: string;
  instanceSlug?: string | null;
  dbPath?: string;
  apiBase: string;
  serverState: string;
  serverError?: string;
  configStatus: string;
  configError?: string;
  authRequired?: boolean;
  authModeEnvSet: boolean;
  runModeDev: boolean;
  configFiles: readonly { label: string; path: string; exists: boolean }[];
  version?: string;
  gitSha?: string;
  runtime: string;
  platform: string;
}

export interface DiagnosticsOverlayOptions {
  getSnapshot: () => TuiDiagnosticsSnapshot;
  getViewportRows?: () => number;
}

/** Full-screen read-only diagnostics page. */
export class DiagnosticsOverlay implements Component, Focusable {
  focused = false;
  private visibleFlag = false;
  private readonly getSnapshot: () => TuiDiagnosticsSnapshot;
  private readonly getViewportRows: () => number;

  constructor(options: DiagnosticsOverlayOptions,) {
    this.getSnapshot = options.getSnapshot;
    this.getViewportRows = options.getViewportRows ?? ((): number => 24);
  }

  isOpen(): boolean {
    return this.visibleFlag;
  }

  open(): void {
    this.visibleFlag = true;
  }

  close(): void {
    this.visibleFlag = false;
  }

  handleInput(_data: string,): void {
    /* read-only */
  }

  render(width: number,): readonly string[] {
    const bodyHeight = Math.max(1, Math.max(8, this.getViewportRows(),) - 3,);
    const s = this.getSnapshot();
    const logSize = s.tuiLogSizeBytes === undefined
      ? "n/a"
      : s.tuiLogSizeBytes < 1024
      ? `${s.tuiLogSizeBytes} B`
      : `${(s.tuiLogSizeBytes / 1024).toFixed(1,)} KiB`;

    const authRequired = s.authRequired === undefined ? "unknown" : s.authRequired ? "true" : "false";
    const rows: string[] = [
      "{bold}Log / state{/bold}",
      `  TUI log: ${escapeMarkup(s.tuiLogPath,)}${s.tuiLogExists ? "" : " {yellow-fg}(missing){/yellow-fg}"}`,
      `  Log size/mtime: ${escapeMarkup(logSize,)} / ${escapeMarkup(s.tuiLogMtime ?? "n/a",)}`,
      `  Instance: ${escapeMarkup(s.instanceDir ?? "n/a",)} (slug: ${escapeMarkup(s.instanceSlug ?? "n/a",)})`,
      `  DB path: ${escapeMarkup(s.dbPath ?? "n/a",)}`,
      "",
      "{bold}Server / config{/bold}",
      `  API base: ${escapeMarkup(s.apiBase,)}`,
      `  Server: ${escapeMarkup(s.serverState,)}${s.serverError ? ` — ${escapeMarkup(s.serverError,)}` : ""}`,
      `  Config: ${escapeMarkup(s.configStatus,)}`,
      `  Config error: ${escapeMarkup(s.configError ?? "none",)}`,
      `  Auth required: ${escapeMarkup(authRequired,)} | AUTH_REQUIRED env: ${
        s.authModeEnvSet ? "set" : "unset"
      } | dev: ${s.runModeDev ? "yes" : "no"}`,
      "",
      "{bold}Config files{/bold}",
      ...s.configFiles.map((f,) =>
        `  ${escapeMarkup(f.label,)}: ${escapeMarkup(f.path,)}${
          f.exists ? " {green-fg}(exists){/green-fg}" : " {gray-fg}(missing){/gray-fg}"
        }`
      ),
      "",
      "{bold}Runtime{/bold}",
      `  Version: ${escapeMarkup(s.version ?? "unknown",)} | Git: ${escapeMarkup(s.gitSha ?? "unknown",)}`,
      `  Runtime: ${escapeMarkup(s.runtime,)} | ${escapeMarkup(s.platform,)}`,
      `  Images: ${escapeMarkup(formatTerminalImageDetection(detectTerminalImageSupport(process.env,),),)}`,
    ];

    while (rows.length < bodyHeight) { rows.push("",); }
    return [
      ...renderFramed({ title: "Diagnostics / logs", rows: rows.slice(0, bodyHeight,), width, },),
      " c/d/Esc: back",
    ];
  }
}
