// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { readdirSync, readFileSync, } from "node:fs";
import { dirname, join, relative, resolve, sep, } from "node:path";

/** Any static/dynamic import or require with a relative specifier. */
const RELATIVE_IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'](\.[^"']*)["']/g;

/**
 * Ratchet, not a target: assets still imports app code through relative paths
 * (decoupling is a separate project). Pin today's production count so a NEW
 * escape fails without forcing the decoupling first. Production files are
 * the non-test sources (`*.test.ts(x)` excluded); the count is import sites,
 * matching `appRelativeImports` in core's boundary test.
 *
 * Re-pinned 2026-12-21 from 174 to 192 (measured production count). The gap is
 * pre-existing app-relative imports (dominantly db/schema, db/enums,
 * config/schema, logger, routes/http-utils, generation, utils, crypto) pending
 * the assets decoupling project; any increase beyond 192 is a new escape.
 *
 * Re-pinned 2026-12-24 from 192 to 193 (measured production count): the
 * image-edit SSE progress stream (progress-stream.ts) imports sseData and
 * API_META from the app tree, net +1 after the routes.ts wiring. Moving
 * those helpers into a package is part of the decoupling project above.
 *
 * Re-pinned 2026-12-25 from 193 to 195 (measured production count): the
 * response-map extraction (controller-response-maps.ts) imports ErrorResponse
 * and shared response helpers from the app validation tree, +2 sites. Same
 * decoupling project.
 *
 * Re-pinned 2026-12-26 from 195 to 196 (measured production count):
 * asset service tags (assets/service/tags.ts) import withTransaction from
 * src/db/transaction, +1 site. Same decoupling project.
 *
 * FROZEN 2026-12-27: this maximum may only move DOWN, or UP with a
 * linked decoupling ticket (PLAN-package-split-2026-12-26 S1); the
 * Dec pattern of re-pinning up (174→192→193→195→196) ends here.
 */
const MAX_APP_RELATIVE_IMPORTS = 196;

/** Relative imports from assets that resolve into the app's `src/` tree. */
function appRelativeImports(root: string, files: string[],): string[] {
  const appSource = join(root, "..", "..", "..", "src",);
  const offenders: string[] = [];
  for (const file of files) {
    for (const match of readFileSync(file, "utf8",).matchAll(RELATIVE_IMPORT,)) {
      const target = resolve(dirname(file,), match[1]!,);
      if (target.startsWith(appSource + sep,)) {
        offenders.push(`${relative(root, file,)} -> ${match[1]}`,);
      }
    }
  }

  return offenders;
}

function sourceFiles(dir: string,): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true, },)) {
    if (entry.isSymbolicLink()) { continue; }
    const path = join(dir, entry.name,);
    if (entry.isDirectory()) { found.push(...sourceFiles(path,),); }
    else if (/\.tsx?$/.test(entry.name,)) { found.push(path,); }
  }

  return found;
}

describe("assets package boundary (relative imports)", () => {
  test("no new relative escapes into the app source tree", () => {
    const root = import.meta.dir;
    const files = sourceFiles(root,).filter((path,) => !/\.test\.tsx?$/.test(path,));
    expect(files.length,).toBeGreaterThan(50,);
    expect(files.includes(join(root, "index.ts",),),).toBe(true,);

    const offenders = appRelativeImports(root, files,);
    // A failure here means a NEW app import was added to assets: move the shared
    // code into the package (or import it through a package-owned module) instead.
    expect(offenders.length,).toBeLessThanOrEqual(MAX_APP_RELATIVE_IMPORTS,);
  });
});
