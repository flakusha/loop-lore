import { describe, expect, it, } from "bun:test";
import { safeParseFloat, safeParseInt, } from "./parse-number";

describe("parse-number (real logic)", () => {
  it("safeParseInt parses valid integer", () => {
    expect(safeParseInt("42",).ok,).toBe(true,);
    const r42 = safeParseInt("42",);
    if (r42.ok) { expect(r42.value,).toBe(42,); }
  });

  it("safeParseInt rejects non-integer", () => {
    expect(safeParseInt("3.14",).ok,).toBe(false,);
    expect(safeParseInt("abc",).ok,).toBe(false,);
    expect(safeParseInt("",).ok,).toBe(false,);
  });

  it("safeParseInt accepts only base-10 integer syntax", () => {
    for (const text of ["0x10", "0b101", "1e3", "1.0", "9007199254740992", "99999999999999999999",]) {
      expect(safeParseInt(text,).ok,).toBe(false,);
    }

    expect(safeParseInt("-12",).ok,).toBe(true,);
    expect(safeParseInt("+3",),).toEqual({ ok: true, value: 3, },);
    expect(safeParseInt(" 42 ",).ok,).toBe(true,);
  });

  it("safeParseFloat parses float", () => {
    expect(safeParseFloat("3.14",).ok,).toBe(true,);
    const rPi = safeParseFloat("3.14",);
    if (rPi.ok) { expect(rPi.value,).toBe(3.14,); }
  });

  it("safeParseFloat rejects non-number", () => {
    expect(safeParseFloat("hello",).ok,).toBe(false,);
    expect(safeParseFloat("",).ok,).toBe(false,);
  });

  it("safeParseFloat rejects radix prefixes and scientific notation", () => {
    for (const text of ["0x10", "0b101", "1e3",]) {
      expect(safeParseFloat(text,).ok,).toBe(false,);
    }
  });

  it("safeParseFloat accepts plain decimal forms", () => {
    expect(safeParseFloat("1.0",),).toEqual({ ok: true, value: 1, },);
    expect(safeParseFloat("+1",),).toEqual({ ok: true, value: 1, },);
    expect(safeParseFloat("99999999999999999999",).ok,).toBe(true,);
  });
});
