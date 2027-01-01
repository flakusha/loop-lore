// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the shared own-player gate: the authenticated user id passes
 * through, another player id is forbidden, and a context without a user is
 * unauthorized.
 */
import { describe, expect, test, } from "bun:test";
import { requireOwnPlayer, } from "./require-own-player";

describe("requireOwnPlayer", () => {
  test("returns the user id when the player id matches", () => {
    expect(requireOwnPlayer({ userId: "user-1", }, "user-1",),).toBe("user-1",);
  });

  test("forbids a player id that is not the caller", () => {
    const result = requireOwnPlayer({ userId: "user-1", }, "user-2",);
    expect(result,).toBeInstanceOf(Response,);
    expect((result as Response).status,).toBe(403,);
  });

  test("is unauthorized when the context carries no user id", () => {
    const result = requireOwnPlayer({}, "user-1",);
    expect(result,).toBeInstanceOf(Response,);
    expect((result as Response).status,).toBe(401,);
  });
});
