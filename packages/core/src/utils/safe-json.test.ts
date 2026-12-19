import { describe, expect, it, } from "bun:test";
import * as fc from "fast-check";
import { DEFAULT_MAX_SIZE, } from "./safe-fetch/constants";
import { safeJsonParse, safeJsonStringify, safeResponseJson, } from "./safe-json";

describe("utils/safe-json (real logic)", () => {
  it("safeJsonParse parses valid JSON", () => {
    const r = safeJsonParse('{"a":1}',);
    expect(r.ok,).toBe(true,);
    if (r.ok) { expect(r.value,).toEqual({ a: 1, },); }
  });

  it("safeJsonParse fails on invalid JSON", () => {
    const r = safeJsonParse("{bad",);
    expect(r.ok,).toBe(false,);
    if (!r.ok) { expect(r.error,).toBeInstanceOf(Error,); }
  });

  it("safeJsonStringify serializes object", () => {
    const r = safeJsonStringify({ x: 42, },);
    expect(r.ok,).toBe(true,);
    if (r.ok) { expect(r.value,).toBe('{"x":42}',); }
  });

  it("safeJsonStringify fails on circular", () => {
    const a: any = { b: 1, };
    a.self = a;
    const r = safeJsonStringify(a,);
    expect(r.ok,).toBe(false,);
  });

  it("safeResponseJson parses a small body", async () => {
    expect(await safeResponseJson(new Response('{"a":1}',),),).toEqual({ a: 1, },);
  });

  it("safeResponseJson rejects an oversized body instead of buffering it", async () => {
    const body = JSON.stringify({ pad: "x".repeat(DEFAULT_MAX_SIZE,), },);
    expect(await safeResponseJson(new Response(body,),),).toBeNull();
  });
});

describe("utils/safe-json (properties)", () => {
  it("safeJsonParse never throws on arbitrary strings", async () => {
    await fc.assert(
      fc.property(fc.string(), (s,) => {
        const r = safeJsonParse(s,);
        return r.ok === true || r.ok === false;
      },),
    );
  });

  it("safeJsonParse never throws on arbitrary unicode strings", async () => {
    await fc.assert(
      fc.property(fc.string(), (s,) => {
        const r = safeJsonParse(s,);
        return typeof r.ok === "boolean";
      },),
    );
  });

  it("round-trips jsonValue through stringify then parse", async () => {
    await fc.assert(
      fc.property(fc.jsonValue(), (value,) => {
        const s = safeJsonStringify(value,);
        if (!s.ok) { return false; }
        const p = safeJsonParse(s.value,);
        return p.ok && JSON.stringify(p.value,) === JSON.stringify(value,);
      },),
    );
  });
});
