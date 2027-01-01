// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { readdirSync, readFileSync, } from "node:fs";
import { dirname, join, relative, resolve, sep, } from "node:path";

// Built at runtime so the guard itself cannot match its own source.
const ALIAS = "@" + "/";
const IMPORT_PATTERN = new RegExp("(?:from\\s+|import\\s*\\(|require\\s*\\()\\s*[\"']" + ALIAS,);

/** Any static/dynamic import or require with a relative specifier. */
const RELATIVE_IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'](\.[^"']*)["']/g;

/**
 * Ratchet, not a target: core still imports app code through relative paths
 * (decoupling is a separate project). Pin today's count so a NEW escape fails
 * without forcing the 85-file decoupling first.
 *
 * FROZEN 2026-12-27: maxima may only move DOWN, or UP with a linked
 * decoupling ticket (PLAN-package-split-2026-12-26 S1); assets was
 * re-pinned up 174→195 during Dec — that pattern ends here.
 */
const MAX_APP_RELATIVE_IMPORTS = 141;

/** Relative imports from core that resolve into the app's `src/` tree. */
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

describe("core package boundary", () => {
  test("core sources never import the app alias", () => {
    // TODO(env): bun-only — use fileURLToPath(import.meta.url) dirname when a Node test target lands.
    const root = import.meta.dir;
    const files = sourceFiles(root,);
    expect(files.length,).toBeGreaterThan(100,);
    expect(files.includes(join(root, "index.ts",),),).toBe(true,);

    const offenders = files.filter((path,) => IMPORT_PATTERN.test(readFileSync(path, "utf8",),));
    expect(offenders.map((path,) => relative(root, path,)),).toEqual([],);
  });

  test("no new relative escapes into the app source tree", () => {
    const root = import.meta.dir;
    const offenders = appRelativeImports(root, sourceFiles(root,),);
    // A failure here means a NEW app import was added to core: move the shared
    // code into core (or import it through a core-owned module) instead.
    expect(offenders.length,).toBeLessThanOrEqual(MAX_APP_RELATIVE_IMPORTS,);
  });

  test("alias detector flags an aliased import but not a relative one", () => {
    expect(IMPORT_PATTERN.test('import { x, } from "' + ALIAS + 'x";',),).toBe(true,);
    expect(IMPORT_PATTERN.test('import { x, } from "./x";',),).toBe(false,);
  });
});
