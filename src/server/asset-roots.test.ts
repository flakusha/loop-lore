// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { join, } from "node:path";
import { resolveAssetRoots, } from "./asset-roots";

describe("resolveAssetRoots", () => {
  test("without instance env, keeps the checkout's dist paths", () => {
    const roots = resolveAssetRoots({},);
    expect(roots.publicDir,).toBe(join(roots.repoRoot, "dist", "public",),);
    expect(roots.docsDir,).toBe(roots.sourceDocsDir,);
    expect(roots.docsDir,).not.toBe(join(roots.baseDir, "docs",),);
  });

  test("a PORT-derived slug alone isolates roots per instance", () => {
    const roots = resolveAssetRoots({ PORT: "43128", },);
    expect(roots.baseDir,).toContain(join("port-43128", "assets",),);
    expect(roots.publicDir,).toBe(join(roots.baseDir, "public",),);
    expect(roots.docsDir,).toBe(join(roots.baseDir, "docs",),);
  });

  test("explicit output env moves all mutable roots out of the checkout", () => {
    const base = join(import.meta.dir, "..", "..", ".tmp", "asset-roots-probe",);
    const roots = resolveAssetRoots({ LOOP_LORE_ASSET_OUTPUT_DIR: base, },);
    expect(roots.baseDir,).toBe(base,);
    expect(roots.publicDir,).toBe(join(base, "public",),);
    expect(roots.docsDir,).toBe(join(base, "docs",),);
    expect(roots.sourceDocsDir,).toBe(join(roots.repoRoot, "docs", ".vitepress", "dist",),);
  });

  test("XDG state env isolates each instance under its state dir", () => {
    const roots = resolveAssetRoots({
      XDG_STATE_HOME: join(import.meta.dir, "..", "..", ".tmp", "asset-roots-xdg",),
      LOOP_LORE_INSTANCE: "probe",
      PORT: "43127",
    },);

    expect(roots.baseDir,).toContain(join("asset-roots-xdg",),);
    expect(roots.baseDir,).toContain("probe",);
    expect(roots.publicDir,).toBe(join(roots.baseDir, "public",),);
  });
});
