// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { isLedgerUniqueViolation, } from "./replay";

describe("isLedgerUniqueViolation", () => {
  test("matches the xp_ledger unique collision by code and message", () => {
    const byMessage = new Error("UNIQUE constraint failed: xp_ledger.actor_id",);
    expect(isLedgerUniqueViolation(byMessage,),).toBe(true,);
    expect(isLedgerUniqueViolation({
      code: "SQLITE_CONSTRAINT_UNIQUE",
      message: "insert into xp_ledger failed",
    },),).toBe(false,);
  });

  test("the sqlite code alone is not enough without the xp_ledger table in the message", () => {
    const coded = Object.assign(new Error("constraint failed on users",), {
      code: "SQLITE_CONSTRAINT_UNIQUE",
    },);

    expect(isLedgerUniqueViolation(coded,),).toBe(false,);
    const codedLedger = Object.assign(new Error("insert into xp_ledger failed",), {
      code: "SQLITE_CONSTRAINT_UNIQUE",
    },);

    expect(isLedgerUniqueViolation(codedLedger,),).toBe(true,);
  });

  test("a different table's unique violation does not match", () => {
    expect(isLedgerUniqueViolation(new Error("UNIQUE constraint failed: users.email",),),).toBe(false,);
  });

  test("non-error and empty causes never match", () => {
    expect(isLedgerUniqueViolation(null,),).toBe(false,);
    expect(isLedgerUniqueViolation(undefined,),).toBe(false,);
    expect(isLedgerUniqueViolation("boom",),).toBe(false,);
    expect(isLedgerUniqueViolation(42,),).toBe(false,);
  });
});
