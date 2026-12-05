// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { AUTH_COOKIE, authCookieName, readNamedCookie, } from "./instance-cookie";

const originalInstance = process.env.LOOP_LORE_INSTANCE;

afterEach(() => {
  if (originalInstance === undefined) { delete process.env.LOOP_LORE_INSTANCE; }
  else { process.env.LOOP_LORE_INSTANCE = originalInstance; }
},);

describe("instance-scoped auth cookie", () => {
  test("default instance keeps the historical cookie name", () => {
    delete process.env.LOOP_LORE_INSTANCE;
    expect(authCookieName(),).toBe(AUTH_COOKIE,);
  });

  test("a named instance gets its own cookie name", () => {
    process.env.LOOP_LORE_INSTANCE = "beta";
    expect(authCookieName(),).toBe("ll_token_beta",);
  });

  test("readNamedCookie matches an exact name, including mid-header", () => {
    expect(readNamedCookie("other=1; ll_token_beta=tok; x=2", "ll_token_beta",),).toBe("tok",);
    expect(readNamedCookie("other=1; ll_token=global", "ll_token_beta",),).toBeNull();
    expect(readNamedCookie(null, "ll_token",),).toBeNull();
  });
});
