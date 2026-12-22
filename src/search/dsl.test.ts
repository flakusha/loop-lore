import { describe, expect, it, } from "bun:test";
import {
  DSL_ALIASES,
  DSL_FIELDS,
  DSL_MAX_CLAUSES,
  DSL_MAX_FIELD_CLAUSES,
  DSL_MAX_VALUE_LENGTH,
  DSL_SURFACES,
  type DslClause,
  type DslNotice,
  parseDsl,
} from "./dsl";
import { buildClause, dedupeScopeClauses, } from "./dsl/clause";
import { parseOperand, } from "./dsl/operand";
import { tokenize, } from "./dsl/tokenizer";

describe("search/dsl (plain detection — hard invariant)", () => {
  it("keeps operator-free queries plain with no clauses and no notices", () => {
    const result = parseDsl("hello world",);
    expect(result.mode,).toBe("plain",);
    expect(result.clauses,).toEqual([],);
    expect(result.terms,).toEqual(["hello", "world",],);
    expect(result.notices,).toEqual([],);
  });

  it("keeps colon-bearing text plain", () => {
    for (const q of ["12:30", "16:9", "https://x/y", "foo:bar",]) {
      const result = parseDsl(q,);
      expect(result.mode,).toBe("plain",);
      expect(result.clauses,).toEqual([],);
      expect(result.notices,).toEqual([],);
      expect(result.terms,).toEqual([q,],);
    }
  });

  it("keeps a field-shaped clause without a value plain", () => {
    const result = parseDsl("type:",);
    expect(result.mode,).toBe("plain",);
    expect(result.clauses,).toEqual([],);
    expect(result.notices,).toEqual([],);
  });

  it("engages DSL mode on one allowlisted clause and strips it from terms", () => {
    const result = parseDsl("dragon type:video",);
    expect(result.mode,).toBe("dsl",);
    expect(result.terms,).toEqual(["dragon",],);
    expect(result.clauses,).toHaveLength(1,);
    expect(result.clauses[0]?.field,).toBe("type",);
  });
});

describe("search/dsl (quotes and escapes)", () => {
  it("keeps whitespace inside a quoted value", () => {
    const clause = parseDsl('type:"my video"',).clauses[0];
    expect(clause?.field,).toBe("type",);
    expect(clause?.values[0]?.raw,).toBe("my video",);
  });

  it('unescapes \\" and \\\\ inside quotes only', () => {
    expect(parseDsl('filename:"a\\"b"',).clauses[0]?.values[0]?.raw,).toBe('a"b',);
    expect(parseDsl('filename:"a\\\\b"',).clauses[0]?.values[0]?.raw,).toBe("a\\b",);
  });

  it("treats a backslash outside quotes as literal text", () => {
    const result = parseDsl("C:\\path\\to",);
    expect(result.mode,).toBe("plain",);
    expect(result.terms,).toEqual(["C:\\path\\to",],);
  });

  it("collapses a quoted free term to its inner text", () => {
    expect(parseDsl('"exact phrase"',).terms,).toEqual(["exact phrase",],);
  });
});

describe("search/dsl (negation)", () => {
  it("negates a field clause", () => {
    const clause = parseDsl("-type:video",).clauses[0];
    expect(clause?.field,).toBe("type",);
    expect(clause?.negated,).toBe(true,);
  });

  it("routes a negated free term to excludedTerms", () => {
    const result = parseDsl('-"exact phrase" type:video',);
    expect(result.terms,).toEqual([],);
    expect(result.excludedTerms,).toEqual(["exact phrase",],);
  });

  it("leaves hyphenated interior text alone", () => {
    const result = parseDsl("well-known",);
    expect(result.terms,).toEqual(["well-known",],);
    expect(result.excludedTerms,).toEqual([],);
  });
});

describe("search/dsl (ranges and compares)", () => {
  it("parses every compare form", () => {
    expect(parseDsl("width:>=1024",).clauses[0]?.operator,).toBe("gte",);
    expect(parseDsl("width:>1024",).clauses[0]?.operator,).toBe("gt",);
    expect(parseDsl("width:<=1024",).clauses[0]?.operator,).toBe("lte",);
    expect(parseDsl("width:<1024",).clauses[0]?.operator,).toBe("lt",);
    expect(parseDsl("width:1024",).clauses[0]?.operator,).toBe("eq",);
  });

  it("parses a numeric range", () => {
    const clause = parseDsl("width:1024..2048",).clauses[0];
    expect(clause?.operator,).toBe("range",);
    expect(clause?.values.map((v,) => v.number),).toEqual([1024, 2048,],);
  });

  it("applies unit suffixes and ratios", () => {
    const size = parseDsl("size:1MB..10MB",).clauses[0];
    expect(size?.values.map((v,) => v.number),).toEqual([1024 ** 2, 10 * 1024 ** 2,],);
    expect(parseDsl("duration:2m",).clauses[0]?.values[0]?.number,).toBe(120,);
    expect(parseDsl("aspect:>=16/9",).clauses[0]?.values[0]?.number,).toBeCloseTo(16 / 9,);
  });

  it("parses a date range", () => {
    const clause = parseDsl("created:2026-01-01..2026-02-01",).clauses[0];
    expect(clause?.operator,).toBe("range",);
    expect(clause?.values.map((v,) => v.date),).toEqual(["2026-01-01", "2026-02-01",],);
  });

  it("drops a reversed range with a bad-range notice", () => {
    const result = parseDsl("width:2048..1024",);
    expect(result.clauses,).toEqual([],);
    expect(result.notices,).toEqual([{ code: "bad-range", field: "width", },],);
  });

  it("drops a reversed date range with a bad-range notice", () => {
    const result = parseDsl("created:2026-02-01..2026-01-01",);
    expect(result.clauses,).toEqual([],);
    expect(result.notices.some((n,) => n.code === "bad-range"),).toBe(true,);
  });

  it("drops unparseable and overflowing operands with a bad-range notice", () => {
    for (
      const q of [
        "width:>=abc",
        "width:10.5",
        "height:>10.5",
        "width:10..20.5",
        "created:2026-13-40",
        "size:99999999999999999999",
      ]
    ) {
      const result = parseDsl(q,);
      expect(result.clauses,).toEqual([],);
      expect(result.notices.some((n,) => n.code === "bad-range"),).toBe(true,);
    }
  });

  it("keeps decimals on non-integer numeric fields (aspect)", () => {
    expect(parseDsl("aspect:1.5",).clauses[0]?.values[0]?.number,).toBe(1.5,);
    expect(parseDsl("width:10.0",).clauses[0]?.values[0]?.number,).toBe(10,);
  });

  it("rejects an impossible calendar day", () => {
    expect(parseDsl("created:2026-02-29",).notices,).toEqual([{ code: "bad-range", field: "created", },],);
    expect(parseDsl("created:2024-02-29",).clauses[0]?.values[0]?.date,).toBe("2024-02-29",);
  });

  it("keeps the other clauses when one range is bad", () => {
    const result = parseDsl("width:2048..1024 type:video",);
    expect(result.clauses.map((c,) => c.field),).toEqual(["type",],);
    expect(result.notices.some((n,) => n.code === "bad-range"),).toBe(true,);
  });
});

describe("search/dsl (caps)", () => {
  it("ignores field clauses past the field cap", () => {
    const q = "type:image mime:image/png filename:a ext:png width:1 height:2 size:1 duration:1 tag:x";
    const result = parseDsl(q,);
    expect(result.clauses,).toHaveLength(DSL_MAX_FIELD_CLAUSES,);
    expect(result.notices.some((n,) => n.code === "clause-cap"),).toBe(true,);
  });

  it("ignores clauses past the total cap", () => {
    const q = Array.from({ length: DSL_MAX_CLAUSES + 4, }, (_, i,) => `t${i}`,).join(" ",);
    const result = parseDsl(q,);
    expect(result.terms,).toHaveLength(DSL_MAX_CLAUSES,);
    expect(result.notices.some((n,) => n.code === "clause-cap"),).toBe(true,);
  });

  it("drops a value longer than the value cap", () => {
    const result = parseDsl(`filename:${"a".repeat(DSL_MAX_VALUE_LENGTH + 1,)}`,);
    expect(result.clauses,).toEqual([],);
    expect(result.notices,).toEqual([{ code: "clause-cap", field: "filename", },],);
  });
});

describe("search/dsl (malformed input)", () => {
  it("falls back to plain with a malformed notice on an unterminated quote", () => {
    for (const q of ['type:"unterminated', 'type:video "oops',]) {
      const result = parseDsl(q,);
      expect(result.mode,).toBe("plain",);
      expect(result.clauses,).toEqual([],);
      expect(result.notices,).toEqual([{ code: "malformed", },],);
    }
  });
});

describe("search/dsl (surface support)", () => {
  it("reports unsupported surfaces for an assets-only field", () => {
    const result = parseDsl("tag:x",);
    expect(result.mode,).toBe("dsl",);
    expect(
      result.notices.filter((n,) => n.code === "unsupported-field" && n.field === "tag").map((n,) => n.surface),
    ).toEqual(["chats", "messages", "characters",],);
  });

  it("reports every surface for a field that exists nowhere", () => {
    const result = parseDsl("edited-by:x",);
    expect(result.notices.filter((n,) => n.code === "unsupported-field"),).toHaveLength(DSL_SURFACES.length,);
  });

  it("restricts fan-out with in:", () => {
    const result = parseDsl("in:messages dragon",);
    expect(result.mode,).toBe("dsl",);
    expect(result.surfaces,).toEqual(["messages",],);
    expect(result.terms,).toEqual(["dragon",],);
  });

  it("narrows unsupported notices to the fanned-out surfaces", () => {
    const result = parseDsl("in:messages tag:x",);
    expect(result.notices,).toEqual([{ code: "unsupported-field", field: "tag", surface: "messages", },],);
  });

  it("reports an unknown surface value as unresolved-value", () => {
    const result = parseDsl("in:bogus",);
    expect(result.clauses,).toEqual([],);
    expect(result.notices,).toEqual([{ code: "unresolved-value", field: "in", },],);
  });

  it("reports unknown fields only once DSL mode is engaged", () => {
    expect(parseDsl("foo:bar",).notices,).toEqual([],);
    const result = parseDsl("foo:bar type:video",);
    expect(result.mode,).toBe("dsl",);
    expect(result.terms,).toEqual([],);
    expect(result.notices.some((n,) => n.code === "unknown-field" && n.field === "foo"),).toBe(true,);
  });
});

describe("search/dsl (aliases)", () => {
  it("normalizes every alias to its canonical field", () => {
    expect(parseDsl("alt:x",).clauses[0]?.field,).toBe("caption",);
    expect(parseDsl("sender:bob",).clauses[0]?.field,).toBe("author",);
    expect(parseDsl("updated:2026-01-01",).clauses[0]?.field,).toBe("edited",);
    expect(parseDsl("linked-to:chat",).clauses[0]?.field,).toBe("belongs-to",);
    expect(parseDsl("character:bob",).clauses[0]?.field,).toBe("participant",);
  });

  it("forces the comparison operator for before:/after:", () => {
    const before = parseDsl("before:2026-01-01",).clauses[0];
    expect(before?.field,).toBe("created",);
    expect(before?.operator,).toBe("lt",);
    expect(parseDsl("after:2026-01-01",).clauses[0]?.operator,).toBe("gt",);
  });

  it("keeps every alias target in the registry", () => {
    for (const alias of Object.values(DSL_ALIASES,)) {
      expect(DSL_FIELDS[alias.field],).toBeDefined();
    }
  });
});

describe("search/dsl (registry)", () => {
  it("declares at least one surface per field", () => {
    for (const [name, spec,] of Object.entries(DSL_FIELDS,)) {
      expect(Object.keys(spec.surfaces,).length,).toBeGreaterThan(0,);
      expect(name,).not.toBe("",);
    }
  });

  it("restricts in: to the four surfaces", () => {
    expect(DSL_FIELDS.in?.values,).toEqual(DSL_SURFACES,);
  });

  it("normalizes enum values case-insensitively", () => {
    expect(parseDsl("role:Assistant",).clauses[0]?.values[0]?.raw,).toBe("assistant",);
    expect(parseDsl("role:narrator",).notices,).toEqual([{ code: "unresolved-value", field: "role", },],);
  });

  it("rejects a malformed dims value", () => {
    expect(parseDsl("dims:1024x768",).clauses[0]?.values[0]?.raw,).toBe("1024x768",);
    expect(parseDsl("dims:wide",).notices,).toEqual([{ code: "unresolved-value", field: "dims", },],);
  });
});

describe("search/dsl (tokenizer)", () => {
  it("splits bare and quoted segments and joins adjacent ones", () => {
    expect(tokenize('type:"my video" tag:x',),).toEqual([
      { negated: false, segments: [{ text: "type:", quoted: false, }, { text: "my video", quoted: true, },], },
      { negated: false, segments: [{ text: "tag:x", quoted: false, },], },
    ],);
  });

  it("returns null for an unterminated quote", () => {
    expect(tokenize('type:"open',),).toBeNull();
  });

  it("marks a leading negation and drops the bare minus segment", () => {
    expect(tokenize("-type:image",)?.[0]?.negated,).toBe(true,);
    expect(tokenize('-"quoted"',)?.[0]?.negated,).toBe(true,);
    expect(tokenize("plain",)?.[0]?.negated,).toBe(false,);
  });
});

describe("search/dsl (operands)", () => {
  it("applies unit multipliers and ratios", () => {
    expect(parseOperand(DSL_FIELDS.size!, "10kb",)?.number,).toBe(10 * 1024,);
    expect(parseOperand(DSL_FIELDS.aspect!, "16/9",)?.number,).toBeCloseTo(16 / 9,);
  });

  it("rejects impossible dates and unknown units", () => {
    expect(parseOperand(DSL_FIELDS.created!, "2026-02-30",),).toBeNull();
    expect(parseOperand(DSL_FIELDS.size!, "10zb",),).toBeNull();
  });
});

describe("search/dsl (clause builder)", () => {
  it("rejects a reversed numeric range", () => {
    expect(buildClause(DSL_FIELDS.size!, "size", false, "10..1", undefined,),).toEqual({
      code: "bad-range",
      field: "size",
    },);
  });

  it("canonicalizes enum values and honors compare prefixes", () => {
    expect(buildClause(DSL_FIELDS.role!, "role", false, "USER", undefined,),).toEqual({
      field: "role",
      negated: false,
      operator: "eq",
      values: [{ raw: "user", },],
    },);

    expect(buildClause(DSL_FIELDS.created!, "created", false, ">=2026-01-02", undefined,),).toMatchObject({
      operator: "gte",
    },);
  });
});

describe("search/dsl (scope dedupe)", () => {
  it("keeps the last in: clause and reports the conflict", () => {
    const notices: DslNotice[] = [];
    const clauses: DslClause[] = [
      { field: "in", negated: false, operator: "eq", values: [{ raw: "chats", },], },
      { field: "in", negated: false, operator: "eq", values: [{ raw: "assets", },], },
    ];

    dedupeScopeClauses(clauses, notices,);
    expect(clauses.map((c,) => c.values[0]?.raw),).toEqual(["assets",],);
    expect(notices,).toEqual([{ code: "conflicting-scope", field: "in", },],);
  });
});
