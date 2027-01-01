// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Encoded-path traversal regressions for static/public file resolution
 * (TASK-add-security-regression-tests-for-critical-high-bugs — path family).
 *
 * `resolvePublicFilePath` (src/server/static-files.ts) receives the RAW
 * `url.pathname`, which stays percent-encoded. Its containment guard
 * (`normalize(join(root, pathname))` + prefix check) is only sound while the
 * input stays encoded: `%2e%2e` is an ordinary directory name to `normalize`,
 * but DECODING before joining turns it into `../` and escapes the root.
 *
 * These tests pin that contract with a sentinel file placed OUTSIDE the
 * root: every hostile shape must resolve to `null` (or stay inside the
 * root) and the sentinel must never be read. A future change that decodes
 * the pathname, normalizes before joining, or strips the prefix check makes
 * these fail.
 *
 * The docs handler (`handleDocsRequest`) shares the same guard shape but is
 * bound to the module-level DOCS_PATH; it is exercised in the isolated-gate
 * suite (static-files.test.ts) — see residuals in the lane evidence.
 */
import { describe, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { resolvePublicFilePath, } from "./static-files";

const SENTINEL_NAME = "outside-secret.txt";
const SENTINEL_BODY = "OUTSIDE-SENTINEL-CONTENT";

/** Temp root with one in-root file and one sentinel OUTSIDE of it. */
function makeRoot(): { root: string; outside: string; cleanup: () => void } {
  const parent = mkdtempSync(join(tmpdir(), "ll-encoded-traversal-",),);
  const root = join(parent, "public",);
  mkdirSync(root, { recursive: true, },);
  writeFileSync(join(root, "index.html",), "<html>in-root</html>",);
  const outside = join(parent, SENTINEL_NAME,);
  writeFileSync(outside, SENTINEL_BODY,);
  return {
    root,
    outside,
    cleanup: () => rmSync(parent, { recursive: true, force: true, },),
  };
}

/** Hostile pathnames that must never resolve outside `root`. */
const HOSTILE_PATHNAMES: readonly string[] = [
  "/../outside-secret.txt", // literal control (already pinned upstream)
  "/%2e%2e/outside-secret.txt", // encoded dot-dot segment
  "/%2e%2e%2foutside-secret.txt", // fully encoded separator
  "/..%2foutside-secret.txt", // encoded separator only
  "/%2e%2e%5coutside-secret.txt", // encoded backslash separator
  "/..%5coutside-secret.txt", // encoded backslash only
  "/../%2e%2e/outside-secret.txt", // mixed literal + encoded
  "/..%2f..%2foutside-secret.txt", // repeated encoded climbs
  "/%252e%252e/outside-secret.txt", // double-encoded
  "/../outside-secret.txt%00.png", // NUL byte suffix
  "/outside-secret.txt%00", // trailing NUL
  "/%2f..%2f..%2foutside-secret.txt", // encoded absolute-ish climb
];

describe("resolvePublicFilePath — encoded pathnames stay contained", () => {
  test("control: an in-root file resolves and the sentinel is readable directly", () => {
    const fx = makeRoot();
    try {
      // Proves the fixture itself can read the sentinel — the assertions below
      // are meaningful only if the file is reachable when the guard is absent.
      expect(readFileSync(fx.outside, "utf8",),).toBe(SENTINEL_BODY,);
      expect(resolvePublicFilePath(fx.root, "/index.html",),).toBe(join(fx.root, "index.html",),);
    } finally {
      fx.cleanup();
    }
  });

  for (const pathname of HOSTILE_PATHNAMES) {
    test(`hostile pathname ${pathname} never escapes the root`, () => {
      const fx = makeRoot();
      try {
        const resolved = resolvePublicFilePath(fx.root, pathname,);
        if (resolved !== null) {
          // Whatever resolves must be inside the root — never the sentinel.
          expect(resolved.startsWith(`${fx.root}/`,),).toBe(true,);
          expect(resolved,).not.toBe(fx.outside,);
        }

        // And in no case may the sentinel bytes leak into a response.
        const nonApi = resolvePublicFilePath(fx.root, pathname,);
        if (nonApi !== null) {
          const body = readFileSync(nonApi, "utf8",);
          expect(body.includes(SENTINEL_BODY,),).toBe(false,);
        }
      } finally {
        fx.cleanup();
      }
    });
  }
});
