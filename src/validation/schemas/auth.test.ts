// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** MAX_CREDENTIAL_LENGTH must stay the bound the login schema actually enforces. */
import { Value, } from "@sinclair/typebox/value";
import { describe, expect, test, } from "bun:test";
import { LoginBody, MAX_CREDENTIAL_LENGTH, } from "./auth";

describe("MAX_CREDENTIAL_LENGTH", () => {
  test("is a positive integer", () => {
    expect(Number.isInteger(MAX_CREDENTIAL_LENGTH,),).toBe(true,);
    expect(MAX_CREDENTIAL_LENGTH,).toBeGreaterThan(0,);
  });

  test("is the maxLength the login schema enforces", () => {
    const atLimit = "x".repeat(MAX_CREDENTIAL_LENGTH,);
    expect(Value.Check(LoginBody, { username: atLimit, password: atLimit, },),).toBe(true,);
    const overLimit = "x".repeat(MAX_CREDENTIAL_LENGTH + 1,);
    expect(Value.Check(LoginBody, { username: overLimit, password: "pw", },),).toBe(false,);
    expect(Value.Check(LoginBody, { username: "user", password: overLimit, },),).toBe(false,);
  });
});
