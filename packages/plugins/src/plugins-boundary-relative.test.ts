// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { readdirSync, readFileSync, } from "node:fs";
import { dirname, join, relative, resolve, sep, } from "node:path";

/** Any static/dynamic import or require with a relative specifier. */
const RELATIVE_IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'](\.[^"']*)["']/g;

/**
 * Ratchet, not a target: plugins still imports app code through relative paths
 * (decoupling is a separate project). Pin today's production count so a NEW
 * escape fails without forcing the decoupling first. Production files are
 * the non-test sources (`*.test.ts(x)` excluded); the count is import sites,
 * matching `appRelativeImports` in core's boundary test.
 */
const MAX_APP_RELATIVE_IMPORTS = 37;

/** Relative imports from plugins that resolve into the app's `src/` tree. */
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

describe("plugins package boundary (relative imports)", () => {
  test("no new relative escapes into the app source tree", () => {
    const root = import.meta.dir;
    const files = sourceFiles(root,).filter((path,) => !/\.test\.tsx?$/.test(path,),);
    expect(files.length,).toBeGreaterThan(10,);
    expect(files.includes(join(root, "index.ts",),),).toBe(true,);

    const offenders = appRelativeImports(root, files,);
    // A failure here means a NEW app import was added to plugins: move the shared
    // code into the package (or import it through a package-owned module) instead.
    expect(offenders.length,).toBeLessThanOrEqual(MAX_APP_RELATIVE_IMPORTS,);
  });
});
