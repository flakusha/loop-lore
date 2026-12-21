// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Tests for the asset file-serving helper. */
import { describe, expect, test, } from "bun:test";
import { AssetVisibility, } from "../../../../src/db/enums";
import { serveFile, } from "./serve-file";

import { join, } from "node:path";

// package.json doubles as the "existing file" fixture — no scratch files.
// Anchored to the repo root via import.meta so cwd never matters.
const EXISTING = join(import.meta.dir, "..", "..", "..", "..", "package.json",);

describe("serveFile", () => {
  test("missing file returns 404", async () => {
    const res = await serveFile("/nonexistent/path/file.bin", "application/octet-stream",);
    expect(res.status,).toBe(404,);
  });

  test("serves the file bytes with content type and immutable cache", async () => {
    const res = await serveFile(EXISTING, "application/json",);
    expect(res.status,).toBe(200,);
    expect(res.headers.get("Content-Type",),).toBe("application/json",);
    expect(res.headers.get("Cache-Control",),).toMatch(/public, max-age=\d+, immutable/,);
    expect((await res.text()).length,).toBeGreaterThan(0,);
  });

  test("private and shared assets are never cached by shared caches", async () => {
    const privateRes = await serveFile(EXISTING, "application/json", {
      visibility: AssetVisibility.Private,
    },);

    const sharedRes = await serveFile(EXISTING, "application/json", {
      visibility: AssetVisibility.Shared,
    },);

    expect(privateRes.headers.get("Cache-Control",),).toBe("private, no-store",);
    expect(sharedRes.headers.get("Cache-Control",),).toBe("private, no-store",);
  });

  test("public assets keep immutable caching and honor extra headers", async () => {
    const res = await serveFile(EXISTING, "application/json", {
      visibility: AssetVisibility.Public,
      extraHeaders: { "X-Custom": "yes", },
    },);

    expect(res.headers.get("Cache-Control",),).toMatch(/public, max-age=\d+, immutable/,);
    expect(res.headers.get("X-Custom",),).toBe("yes",);
  });

  test("extra headers cannot override the security headers", async () => {
    const res = await serveFile(EXISTING, "application/json", {
      extraHeaders: {
        "X-Content-Type-Options": "spoofed",
        "Cache-Control": "public, max-age=999999",
        "Content-Type": "text/html",
      },
    },);

    expect(res.headers.get("X-Content-Type-Options",),).toBe("nosniff",);
    expect(res.headers.get("Content-Type",),).toBe("application/json",);
    expect(res.headers.get("Cache-Control",),).toMatch(/public, max-age=\d+, immutable/,);
  });
});
