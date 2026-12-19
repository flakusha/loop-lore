// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for frontend/alpine/setup-banner.ts — first-run banner readiness
 * derived from the setup-state `checks` list.
 */

import { describe, expect, test, } from "bun:test";
import { setupStateOk, } from "./setup-banner";

describe("setupStateOk", () => {
  test("true when every check passes", () => {
    expect(setupStateOk({ checks: [{ id: "env.pii", ok: true, }, { id: "tls", ok: true, hint: "x", },], },),).toBe(
      true,
    );
  });

  test("false when any check fails", () => {
    expect(setupStateOk({ checks: [{ id: "env.pii", ok: true, }, { id: "tls", ok: false, },], },),).toBe(false,);
  });

  test("false when a check has no ok flag", () => {
    expect(setupStateOk({ checks: [{ id: "env.pii", },], },),).toBe(false,);
  });

  test("false for an empty checks list", () => {
    expect(setupStateOk({ checks: [], },),).toBe(false,);
  });

  test("false for malformed payloads", () => {
    expect(setupStateOk(null,),).toBe(false,);
    expect(setupStateOk(undefined,),).toBe(false,);
    expect(setupStateOk("ok",),).toBe(false,);
    expect(setupStateOk({ ok: true, },),).toBe(false,);
    expect(setupStateOk({ checks: "all", },),).toBe(false,);
    expect(setupStateOk({ checks: [null,], },),).toBe(false,);
    expect(setupStateOk({ checks: [{ ok: "yes", },], },),).toBe(false,);
  });
});
