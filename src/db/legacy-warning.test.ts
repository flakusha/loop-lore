// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { legacyWarningTarget, } from "./index";

describe("legacyWarningTarget", () => {
  test("an explicit DB path suppresses the legacy-data warning", () => {
    expect(legacyWarningTarget("/state/chosen.db", "/repo/loop-lore-data/loop-lore.db",),).toBeNull();
  });

  test("no legacy file means no warning", () => {
    expect(legacyWarningTarget(undefined, null,),).toBeNull();
  });

  test("an XDG-default DB with a legacy file points at it once", () => {
    expect(legacyWarningTarget(undefined, "/repo/loop-lore-data/loop-lore.db",),).toBe(
      "/repo/loop-lore-data/loop-lore.db",
    );
  });
});
