// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { StringKeyedPerformedHistory, } from "./performed-history";

describe("StringKeyedPerformedHistory", () => {
  test("records and reports health within window", () => {
    let now = 0;
    const h = new StringKeyedPerformedHistory(() => now);
    h.record("a", true,);
    now = 1;
    h.record("a", false,);
    expect(h.health("a",),).toEqual({ successes: 1, failures: 1, },);
    expect(h.health("missing",),).toEqual({ successes: 0, failures: 0, },);
  });

  test("orders by failures then successes and clears", () => {
    let now = 0;
    const h = new StringKeyedPerformedHistory(() => now);
    h.record("bad", false,);
    h.record("good", true,);
    const ordered = h.order([{ id: "bad", }, { id: "good", }, { id: "new", },], (c,) => c.id,);
    expect(ordered.map((c,) => c.id),).toEqual(["good", "new", "bad",],);
    h.clear();
    expect(h.health("bad",),).toEqual({ successes: 0, failures: 0, },);
  });
});
