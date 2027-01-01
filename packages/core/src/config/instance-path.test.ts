// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Direct behavioural tests for resolveInstancePath.
// RESOURCE CONTRACT (parallel-safe): pure path resolution with an explicit
// instanceDir fixture — no env mutation, no fs, no shared mutable state.

import { describe, expect, test, } from "bun:test";
import path from "node:path";
import { DATA_DIR, } from "./constants";
import { DATA_DIR_PLACEHOLDER, resolveInstancePath, } from "./instance-path";

const INSTANCE_DIR = "/srv/loop-lore/port-4010";
const opts = { instanceDir: INSTANCE_DIR, };
const OUTSIDE_ABSOLUTE = path.join(path.dirname(DATA_DIR,), "outside-instance", "data",);

describe("DATA_DIR_PLACEHOLDER", () => {
  test("is the portable schema placeholder", () => {
    expect(DATA_DIR_PLACEHOLDER,).toBe("${DATA_DIR}",);
  });
});

describe("resolveInstancePath", () => {
  test("exact placeholder resolves to instanceDir", () => {
    expect(resolveInstancePath(DATA_DIR_PLACEHOLDER, opts,),).toBe(INSTANCE_DIR,);
  });

  test("placeholder-prefixed paths join onto instanceDir", () => {
    expect(resolveInstancePath(`${DATA_DIR_PLACEHOLDER}/sub`, opts,),).toBe(
      path.join(INSTANCE_DIR, "sub",),
    );

    expect(resolveInstancePath(`${DATA_DIR_PLACEHOLDER}/sub/deep/file.db`, opts,),).toBe(
      path.join(INSTANCE_DIR, "sub/deep/file.db",),
    );
  });

  test("relative paths join onto instanceDir", () => {
    expect(resolveInstancePath("custom/state.db", opts,),).toBe(
      path.join(INSTANCE_DIR, "custom/state.db",),
    );

    expect(resolveInstancePath("./relative", opts,),).toBe(
      path.join(INSTANCE_DIR, "relative",),
    );
  });

  test("absolute paths under DATA_DIR re-anchor onto instanceDir", () => {
    expect(resolveInstancePath(`${DATA_DIR}/cache/thumbs`, opts,),).toBe(
      path.join(INSTANCE_DIR, "cache/thumbs",),
    );

    expect(resolveInstancePath(DATA_DIR, opts,),).toBe(INSTANCE_DIR,);
  });

  test("absolute paths outside DATA_DIR are used verbatim", () => {
    expect(resolveInstancePath(OUTSIDE_ABSOLUTE, opts,),).toBe(OUTSIDE_ABSOLUTE,);
  });
});
