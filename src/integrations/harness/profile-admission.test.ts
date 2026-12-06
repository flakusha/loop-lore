// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { freeTierTosDenied, } from "./profile-admission";

describe("freeTierTosDenied", () => {
  test("a free id without an ack denies fail-closed", () => {
    expect(freeTierTosDenied({ flavor: "coverage-probe-flavor", model: "coverage-probe-model", free: true, },),).toBe(
      true,
    );
  });

  test("paid and unknown ids keep today behavior", () => {
    expect(freeTierTosDenied({ flavor: "coverage-probe-flavor", model: "coverage-probe-model", free: false, },),).toBe(
      false,
    );

    expect(freeTierTosDenied({ flavor: "coverage-probe-flavor", model: "coverage-probe-model", free: null, },),).toBe(
      false,
    );
  });
});
