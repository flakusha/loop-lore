// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { principalKind, } from "../../middleware/principal-kind";
import { requestAuth, } from "./handler-context";

describe("requestAuth", () => {
  test("normalizes absent identity fields to null", () => {
    const auth = requestAuth({},);
    expect(auth.userId,).toBeNull();
    expect(auth.userRole,).toBeNull();
    expect(auth.sessionId,).toBeNull();
    expect(auth.principalKind,).toBeUndefined();
  });

  test("passes derived identity fields through unchanged", () => {
    const kind = principalKind("user",);
    const auth = requestAuth({
      userId: "u1",
      userRole: "admin",
      sessionId: "s1",
      principalKind: kind,
    },);

    expect(auth.userId,).toBe("u1",);
    expect(auth.userRole,).toBe("admin",);
    expect(auth.sessionId,).toBe("s1",);
    expect(auth.principalKind,).toBe(kind,);
  });
});
