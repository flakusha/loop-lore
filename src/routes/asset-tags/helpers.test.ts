// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct behavioural tests for `canCurateGlobal`: owner bypass and the
 * `admin.character` permission check via the existing role constants.
 */
import { describe, expect, test, } from "bun:test";
import { UserRole, } from "../../db/enums-core/users";
import { canCurateGlobal, } from "./helpers";

describe("canCurateGlobal", () => {
  test("owner always bypasses the role check", () => {
    for (const role of [null, UserRole.User, UserRole.Viewer, UserRole.Guest, UserRole.Moderator,]) {
      expect(canCurateGlobal("u1", role, "u1",),).toBe(true,);
    }
  });

  test("non-owner admins with wildcard permission are allowed", () => {
    for (const role of [UserRole.Admin, UserRole.Solo, UserRole.Tester,]) {
      expect(canCurateGlobal("u1", role, "u2",),).toBe(true,);
    }
  });

  test("non-owner non-admin roles are denied", () => {
    for (
      const role of [
        UserRole.Moderator,
        UserRole.User,
        UserRole.Creator,
        UserRole.Player,
        UserRole.Viewer,
        UserRole.Guest,
        UserRole.Bot,
        UserRole.Custom,
      ]
    ) {
      expect(canCurateGlobal("u1", role, "u2",),).toBe(false,);
    }
  });

  test("anonymous non-owner is denied", () => {
    expect(canCurateGlobal("u1", null, "u2",),).toBe(false,);
  });
});
