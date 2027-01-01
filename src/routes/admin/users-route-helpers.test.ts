// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { ADMIN_ROLES, } from "../../validation/schemas";
import { isRole, } from "./users-route-helpers";

describe("isRole", () => {
  test("accepts every admin role", () => {
    for (const role of ADMIN_ROLES) {
      expect(isRole(role,),).toBe(true,);
    }
  });

  test("rejects non-admin and miscased values", () => {
    expect(isRole("superadmin",),).toBe(false,);
    expect(isRole("Admin",),).toBe(false,);
    expect(isRole("",),).toBe(false,);
  });
});
