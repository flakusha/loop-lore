// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { advertisesLogout, toAuthMethods, } from "./acp-auth";

describe("toAuthMethods", () => {
  test("keeps only entries with bounded non-empty id and name", () => {
    expect(toAuthMethods("nope",),).toEqual([],);
    expect(toAuthMethods(null,),).toEqual([],);
    expect(toAuthMethods([
      { id: "good", name: "Good", },
      { id: "", name: "Empty id", },
      { id: "noname", },
      { name: "noid", },
      "not-a-record",
      null,
      { id: 42, name: "Numeric id", },
    ],),).toEqual([
      { id: "good", name: "Good", description: null, type: "agent", },
    ],);
  });

  test("overlong id or name (over 256 chars) drops the entry", () => {
    const longId = "x".repeat(257,);
    const exactId = "y".repeat(256,);
    expect(toAuthMethods([
      { id: longId, name: "Long", },
      { id: exactId, name: "Exact", },
    ],),).toEqual([
      { id: exactId, name: "Exact", description: null, type: "agent", },
    ],);
  });

  test("description is truncated to 512 chars, non-strings become null", () => {
    const described = toAuthMethods([
      { id: "a", name: "A", description: "d".repeat(600,), },
      { id: "b", name: "B", description: 7, },
      { id: "c", name: "C", description: "", },
    ],);

    expect(described[0]?.description,).toBe("d".repeat(512,),);
    expect(described[1]?.description,).toBeNull();
    expect(described[2]?.description,).toBe("",);
  });

  test("only the exact terminal type is kept; everything else is agent", () => {
    const methods = toAuthMethods([
      { id: "t", name: "T", type: "terminal", },
      { id: "a", name: "A", type: "agent", },
      { id: "u", name: "U", type: "TERMINAL", },
      { id: "n", name: "N", },
    ],);

    expect(methods.map((m,) => m.type),).toEqual(["terminal", "agent", "agent", "agent",],);
  });

  test("the 16-item cap slices before filtering", () => {
    const invalid = Array.from({ length: 16, }, () => ({ id: "", name: "", }),);
    expect(toAuthMethods([...invalid, { id: "late", name: "Late", },],),).toEqual([],);
    const valid = Array.from({ length: 20, }, (_, i,) => ({ id: `id-${i}`, name: `Name ${i}`, }),);
    expect(toAuthMethods(valid,).length,).toBe(16,);
  });
});

describe("advertisesLogout", () => {
  test("true only when an auth.logout value is present in either caps slot", () => {
    expect(advertisesLogout(null,),).toBe(false,);
    expect(advertisesLogout({},),).toBe(false,);
    expect(advertisesLogout({ agentCapabilities: {}, },),).toBe(false,);
    expect(advertisesLogout({ agentCapabilities: { auth: {}, }, },),).toBe(false,);
    expect(advertisesLogout({ agentCapabilities: { auth: { logout: null, }, }, },),).toBe(false,);
    expect(advertisesLogout({ agentCapabilities: { auth: { logout: undefined, }, }, },),).toBe(false,);
    expect(advertisesLogout({ agentCapabilities: "nope", },),).toBe(false,);
    expect(advertisesLogout({ agentCapabilities: { auth: { logout: true, }, }, },),).toBe(true,);
    expect(advertisesLogout({ agentCapabilities: { auth: { logout: {}, }, }, },),).toBe(true,);
    expect(advertisesLogout({ capabilities: { auth: { logout: true, }, }, },),).toBe(true,);
  });
});
