// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** MAX_CREDENTIAL_LENGTH must stay the bound the login schema actually enforces. */
import { Value, } from "@sinclair/typebox/value";
import { describe, expect, test, } from "bun:test";
import { LoginBody, MAX_CREDENTIAL_LENGTH, TotpConfirmBody, TotpEnrollBody, TotpVerifyBody, } from "./auth";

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

describe("TotpEnrollBody", () => {
  test("accepts the empty payload the route sends", () => {
    expect(Value.Check(TotpEnrollBody, {},),).toBe(true,);
  });
});

describe("TotpConfirmBody", () => {
  test("accepts a factor id and a code up to the 64-char limit", () => {
    expect(Value.Check(TotpConfirmBody, { factorId: "factor", code: "123456", },),).toBe(true,);
    expect(Value.Check(TotpConfirmBody, { factorId: "factor", code: "x".repeat(64,), },),).toBe(true,);
  });

  test("rejects missing or empty fields and an over-long code", () => {
    expect(Value.Check(TotpConfirmBody, { code: "123456", },),).toBe(false,);
    expect(Value.Check(TotpConfirmBody, { factorId: "factor", },),).toBe(false,);
    expect(Value.Check(TotpConfirmBody, { factorId: "", code: "123456", },),).toBe(false,);
    expect(Value.Check(TotpConfirmBody, { factorId: "factor", code: "", },),).toBe(false,);
    expect(Value.Check(TotpConfirmBody, { factorId: "factor", code: "x".repeat(65,), },),).toBe(false,);
  });
});

describe("TotpVerifyBody", () => {
  test("accepts every allowed purpose", () => {
    for (const purpose of ["login", "stepup", "disable",]) {
      expect(Value.Check(TotpVerifyBody, { factorId: "factor", code: "123456", purpose, },),).toBe(true,);
    }
  });

  test("rejects an unknown purpose and missing fields", () => {
    expect(Value.Check(TotpVerifyBody, { factorId: "factor", code: "123456", purpose: "enroll", },),).toBe(false,);
    expect(Value.Check(TotpVerifyBody, { factorId: "factor", purpose: "login", },),).toBe(false,);
    expect(Value.Check(TotpVerifyBody, { factorId: "factor", code: "x".repeat(65,), purpose: "login", },),).toBe(
      false,
    );
  });
});
