// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** DiagnosticsOverlay renders the snapshot read-only and owns its open state. */
import { describe, expect, it, } from "bun:test";
import { DiagnosticsOverlay, } from "./diagnostics-overlay";

describe("DiagnosticsOverlay", () => {
  it("toggles visibility and renders log, config, and runtime details", () => {
    const overlay = new DiagnosticsOverlay({
      getSnapshot: () => ({
        tuiLogPath: "/tmp/tui.log",
        tuiLogExists: true,
        tuiLogSizeBytes: 2048,
        tuiLogMtime: "2026-12-29T00:00:00Z",
        instanceDir: "/tmp/inst",
        instanceSlug: "default",
        dbPath: "/tmp/db.sqlite",
        apiBase: "http://127.0.0.1:3000",
        serverState: "ready",
        configStatus: "loaded",
        authRequired: true,
        authModeEnvSet: false,
        runModeDev: false,
        configFiles: [{ label: "project config", path: "/tmp/config.yaml", exists: true, },],
        version: "1.2.3",
        gitSha: "abc123",
        runtime: "bun",
        platform: "linux",
      }),
      getViewportRows: () => 30,
    },);

    expect(overlay.isOpen(),).toBe(false,);
    overlay.open();
    overlay.handleInput("d",);
    expect(overlay.isOpen(),).toBe(true,);
    const text = overlay.render(80,).join("\n",);
    expect(text,).toContain("Diagnostics / logs",);
    expect(text,).toContain("/tmp/tui.log",);
    expect(text,).toContain("2.0 KiB",);
    expect(text,).toContain("project config: /tmp/config.yaml",);
    expect(text,).toContain("Version: 1.2.3 | Git: abc123",);
    expect(text,).toContain("Images: image protocol:",);
    overlay.close();
    expect(overlay.isOpen(),).toBe(false,);
  });
});
