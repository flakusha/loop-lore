// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { readdirSync, readFileSync, } from "node:fs";
import { dirname, join, relative, resolve, sep, } from "node:path";

// Built at runtime so the guard itself cannot match its own source.
const ALIAS = "@" + "/";
const IMPORT_PATTERN = new RegExp("(?:from\\s+|import\\s*\\(|require\\s*\\()\\s*[\"']" + ALIAS,);

/**
 * Boundary guard for packages/plugins' RELATIVE imports.
 *
 * `core-boundary.test.ts` bans the app alias (`@/`); this guard covers the
 * other way out of the package: a relative specifier that climbs past
 * `packages/plugins`. Every escape present today is pinned in KNOWN_ESCAPES, so a
 * NEW one cannot be added without editing this file - a visible review
 * decision rather than a silent dependency on app internals.
 *
 * FROZEN 2026-12-27: KNOWN_ESCAPES may only shrink, or grow with a
 * linked decoupling ticket (PLAN-package-split-2026-12-26 S1); the
 * Dec pattern of quietly normalizing new escapes (assets re-pinned
 * up 174→195) ends here.
 */

/**
 * Snapshot of today's reviewed escapes, each `path relative to packages/plugins ->
 * relative specifier`. Shrinking this list is welcome; growing it needs a
 * reason in review.
 */
const KNOWN_ESCAPES: ReadonlySet<string> = new Set(
  `
src/plugins/config-merge.ts -> ../../../../src/utils
src/plugins/config-store.test.ts -> ../../../../src/db/schema
src/plugins/config-store.test.ts -> ../../../../src/integrations/secrets
src/plugins/config-store.test.ts -> ../../../../src/test-utils/create-test-db
src/plugins/config-store.ts -> ../../../../src/db/enums
src/plugins/config-store.ts -> ../../../../src/db/schema
src/plugins/config-store.ts -> ../../../../src/integrations/secrets
src/plugins/config-store.ts -> ../../../../src/logger
src/plugins/config-store.ts -> ../../../../src/utils
src/plugins/event-bus-wiring.test.ts -> ../../../../src/logger
src/plugins/event-bus.ts -> ../../../../src/logger
src/plugins/loader-dispatch.test.ts -> ../../../../src/logger
src/plugins/loader.discovery-failures.test.ts -> ../../../../src/db/schema
src/plugins/loader.discovery-failures.test.ts -> ../../../../src/logger
src/plugins/loader.discovery-failures.test.ts -> ../../../../src/test-utils/create-test-db
src/plugins/loader.test.ts -> ../../../../src/agents/skills/tool
src/plugins/loader.test.ts -> ../../../../src/db/schema
src/plugins/loader.test.ts -> ../../../../src/generation/tools/give-item
src/plugins/loader.test.ts -> ../../../../src/generation/tools/place-item
src/plugins/loader.test.ts -> ../../../../src/generation/tools/write-memory-note
src/plugins/loader.test.ts -> ../../../../src/image-edit/template-registry
src/plugins/loader.test.ts -> ../../../../src/logger
src/plugins/loader.test.ts -> ../../../../src/test-utils/create-test-db
src/plugins/loader.test.ts -> ../../../../src/utils
src/plugins/loader.ts -> ../../../../src/agents/skills/tool
src/plugins/loader.ts -> ../../../../src/db/enums
src/plugins/loader.ts -> ../../../../src/db/schema
src/plugins/loader.ts -> ../../../../src/generation/tools/create-character
src/plugins/loader.ts -> ../../../../src/generation/tools/create-item
src/plugins/loader.ts -> ../../../../src/generation/tools/create-location
src/plugins/loader.ts -> ../../../../src/generation/tools/create-world
src/plugins/loader.ts -> ../../../../src/generation/tools/give-item
src/plugins/loader.ts -> ../../../../src/generation/tools/place-item
src/plugins/loader.ts -> ../../../../src/generation/tools/write-memory-note
src/plugins/loader.ts -> ../../../../src/harness/ask-user-tool
src/plugins/loader.ts -> ../../../../src/harness/web-tools
src/plugins/loader.ts -> ../../../../src/i18n/types
src/plugins/loader.ts -> ../../../../src/logger
src/plugins/manifest-validator.ts -> ../../../../src/integrations/secrets
src/plugins/plugin-auth-wiring.test.ts -> ../../../../src/async/store-registry
src/plugins/plugin-auth-wiring.test.ts -> ../../../../src/config/load
src/plugins/plugin-auth-wiring.test.ts -> ../../../../src/config/schema
src/plugins/plugin-auth-wiring.test.ts -> ../../../../src/db/schema
src/plugins/plugin-auth-wiring.test.ts -> ../../../../src/elysia-app
src/plugins/plugin-auth-wiring.test.ts -> ../../../../src/server
src/plugins/plugin-auth-wiring.test.ts -> ../../../../src/test-utils/create-test-db
src/plugins/registry.ts -> ../../../../src/logger
src/plugins/route-access.ts -> ../../../../src/i18n/types
src/plugins/route-access.ts -> ../../../../src/logger
src/plugins/route-access.ts -> ../../../../src/routes/http-utils
src/plugins/route-access.ts -> ../../../../src/users/permissions
src/plugins/solo-mode-warning.test.ts -> ../../../../src/db/schema
src/plugins/solo-mode-warning.test.ts -> ../../../../src/logger
src/plugins/solo-mode-warning.ts -> ../../../../src/logger
src/plugins/strict-probe.fixture.ts -> ../../../../src/utils
src/plugins/tool-executor-scope.test.ts -> ../../../../src/harness/worktree-scope
src/plugins/tool-executor-scope.test.ts -> ../../../../src/middleware/principal-kind
src/plugins/tool-executor-scope.test.ts -> ../../../../src/test-utils/create-test-db
src/plugins/tool-executor.ts -> ../../../../src/harness/worktree-scope
src/plugins/tool-executor.ts -> ../../../../src/integrations/harness/repo-access/principal-guard
src/plugins/tool-executor.ts -> ../../../../src/utils
src/plugins/tool-policy.test.ts -> ../../../../src/utils
src/plugins/types.ts -> ../../../../src/characters/spec/character
src/plugins/types.ts -> ../../../../src/db/schema
src/plugins/types.ts -> ../../../../src/integrations/harness/repo-access/principal-scope
src/plugins/worker-host.ts -> ../../../../src/logger
src/plugins/worker-host.ts -> ../../../../src/utils
`.trim().split("\n",),
);

/** Matches relative specifiers in import, re-export, dynamic import and require forms. */
const RELATIVE_IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)[\"'](\.{1,2}\/[^\"']+)[\"']/g;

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

function relativeSpecs(text: string,): string[] {
  const specs: string[] = [];
  for (const match of text.matchAll(RELATIVE_IMPORT,)) {
    const spec = match[1];
    if (spec) { specs.push(spec,); }
  }
  return specs;
}

/**
 * @param pluginsRoot - absolute path of packages/plugins
 * @param file - absolute path of the importing source
 * @param spec - the relative specifier
 * @returns the `<file> -> <spec>` allow-list entry when the spec escapes the package
 */
function escapeEntry(pluginsRoot: string, file: string, spec: string,): string | undefined {
  const target = resolve(dirname(file,), spec,);
  if (target === pluginsRoot || target.startsWith(pluginsRoot + sep,)) { return undefined; }
  return `${relative(pluginsRoot, file,)} -> ${spec}`;
}

describe("plugins package boundary (relative imports)", () => {
  test("plugins sources only use the reviewed relative escapes", () => {
    const root = import.meta.dir;
    const pluginsRoot = resolve(root, "..",);
    const escapes = sourceFiles(root,).flatMap((file,) =>
      relativeSpecs(readFileSync(file, "utf8",),).flatMap((spec,) => {
        const entry = escapeEntry(pluginsRoot, file, spec,);
        return entry ? [entry,] : [];
      },)
    );

    const unreviewed = [...new Set(escapes,),].filter((entry,) => !KNOWN_ESCAPES.has(entry,)).sort();
    // A failure here means a NEW app import was added to plugins: move the shared
    // code into the package (or import it through a package-owned module) instead.
    expect(unreviewed,).toEqual([],);
  });

  test("plugins sources never import the app alias", () => {
    // TODO(env): bun-only — use fileURLToPath(import.meta.url) dirname when a Node test target lands.
    const root = import.meta.dir;
    const files = sourceFiles(root,);
    expect(files.length,).toBeGreaterThan(10,);
    expect(files.includes(join(root, "plugins", "index.ts",),),).toBe(true,);

    const offenders = files.filter((path,) => IMPORT_PATTERN.test(readFileSync(path, "utf8",),));
    expect(offenders.map((path,) => relative(root, path,)),).toEqual([],);
  });

  test("escape detector flags a specifier leaving the package but not a sibling", () => {
    // Built at runtime so the guard cannot match its own source.
    const pluginsRoot = resolve(import.meta.dir, "..",);
    const file = join(pluginsRoot, "src/example.ts",);
    const escaping = "../".repeat(4,) + "src/x";
    expect(escapeEntry(pluginsRoot, file, escaping,),).toBe(`src/example.ts -> ${escaping}`,);
    expect(escapeEntry(pluginsRoot, file, "./local",),).toBeUndefined();
  });
});
