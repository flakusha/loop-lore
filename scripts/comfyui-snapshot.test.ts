// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { assertUsableSnapshot, metaPathFor, } from "./comfyui-snapshot";

describe("metaPathFor", () => {
  test("maps the default fixture path to its sidecar", () => {
    expect(
      metaPathFor("src/generation/comfyui-converter/fixtures/object-info.json",),
    ).toBe("src/generation/comfyui-converter/fixtures/object-info.meta.json",);
  });

  test("appends the suffix for non-.json output paths", () => {
    expect(metaPathFor("/tmp/snapshot",),).toBe("/tmp/snapshot.meta.json",);
    expect(metaPathFor("/tmp/snapshot.txt",),).toBe("/tmp/snapshot.txt.meta.json",);
  });

  test("never returns the fixture path itself", () => {
    for (const out of ["a.json", "a", "a.JSON", "a.json.backup",]) {
      expect(metaPathFor(out,),).not.toBe(out,);
    }
  });
});

describe("assertUsableSnapshot", () => {
  test("throws on an empty snapshot before anything is written", () => {
    expect(() => assertUsableSnapshot(0,)).toThrow("zero classes",);
  });

  test("accepts any non-empty snapshot", () => {
    expect(() => assertUsableSnapshot(1,)).not.toThrow();
    expect(() => assertUsableSnapshot(3341,)).not.toThrow();
  });
});
