// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { describe, expect, test, } from "bun:test";
import { parseJsonColumn, } from "./json-column";
import { hasTable, tableColumns, } from "./sqlite-helpers";
import { asString, asTrimmedString, } from "./value-helpers";

describe("openwebui-import value/sqlite/json helpers", () => {
  test("asString returns only strings", () => {
    expect(asString("x",),).toBe("x",);
    expect(asString("",),).toBe("",);
    expect(asString(1,),).toBeNull();
    expect(asString(null,),).toBeNull();
  });

  test("asTrimmedString trims and rejects empty/non-strings", () => {
    expect(asTrimmedString("  hi  ",),).toBe("hi",);
    expect(asTrimmedString("   ",),).toBeNull();
    expect(asTrimmedString("",),).toBeNull();
    expect(asTrimmedString(42,),).toBeNull();
  });

  test("hasTable/tableColumns inspect sqlite schema", () => {
    const db = new Database(":memory:",);
    db.exec("CREATE TABLE t (ID INTEGER, Name TEXT)",);
    expect(hasTable(db, "t",),).toBe(true,);
    expect(hasTable(db, "missing",),).toBe(false,);
    expect([...tableColumns(db, "t",),].sort(),).toEqual(["id", "name",],);
    expect([...tableColumns(db, "missing",),],).toEqual([],);
    db.close();
  });

  test("parseJsonColumn parses valid JSON and handles invalid input", () => {
    expect(parseJsonColumn('{"a":1}',),).toEqual({ a: 1, },);
    expect(parseJsonColumn("  ",),).toBeNull();
    expect(parseJsonColumn(1,),).toBeNull();
    expect(parseJsonColumn("{bad",),).toBeNull();
    expect(parseJsonColumn("{bad", { onInvalid: "raw", },),).toBe("{bad",);
  });
});
