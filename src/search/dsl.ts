// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Omni-search DSL — pure parser + field registry (slice U1).
 *
 * `parseDsl` never throws and never asks for a 400 (OD-8): malformed input
 * falls back to the plain path with a `malformed` notice, and a query without a
 * single allowlisted field clause reports `mode: "plain"` so the caller keeps
 * today's code path verbatim — `12:30`, `16:9`, `https://x/y` and `foo:bar`
 * (unknown field) all stay plain text.
 *
 * No DB, no I/O, no side effects. `DSL_FIELDS` is the single field source of
 * truth the suggest endpoint (slice B) and the pushdown slices derive from.
 */

/** Omni-search surfaces. `characters` is the `actors` table (plan A §1.4). */
export type DslSurface = "assets" | "chats" | "messages" | "characters";

/** Every surface, in fan-out order. */
export const DSL_SURFACES: readonly DslSurface[] = ["assets", "chats", "messages", "characters",];

/** Parser caps (plan A §3). The `q` maxLength cap lives in the route schema (OD-21: 500). */
export const DSL_MAX_FIELD_CLAUSES = 8;
export const DSL_MAX_CLAUSES = 16;
export const DSL_MAX_VALUE_LENGTH = 100;

/** Field support on one surface: EXISTS / DERIVED / MISSING (plan A §1). */
export type DslFieldStatus = "exists" | "derived" | "missing";

/** Value shape; drives range/compare parsing and validation. */
export type DslValueKind = "text" | "number" | "date" | "dims" | "surface";

/** Comparison shape of a clause. */
export type DslOperator = "eq" | "gt" | "gte" | "lt" | "lte" | "range";

/** Additive notice codes; a notice is never an error path. */
export type DslNoticeCode =
  | "unknown-field"
  | "unsupported-field"
  | "bad-range"
  | "malformed"
  | "clause-cap"
  | "unresolved-value"
  | "conflicting-scope";

/** One per-surface registry entry. */
export interface DslSurfaceSupport {
  status: DslFieldStatus;
  /** Case-insensitive enum vocabulary for this surface; omitted when unverified. */
  values?: readonly string[];
}

/** One registry field. */
export interface DslFieldSpec {
  kind: DslValueKind;
  /** Field-level vocabulary the parser validates (single-surface enums only). */
  values?: readonly string[];
  /** Unit suffix → multiplier for `kind: "number"` (OD-5: 1024ⁿ bytes, s/m/h seconds). */
  units?: Readonly<Record<string, number>>;
  /** Per-surface support; a surface absent here is unsupported on it. */
  surfaces: Readonly<Partial<Record<DslSurface, DslSurfaceSupport>>>;
}

/**
 * The field registry — canonical names only, aliases live in {@link DSL_ALIASES}.
 * Column/expression names are intentionally NOT stored here: the pushdown
 * slices own their SQL, this list owns which fields exist per surface.
 */
export const DSL_FIELDS: Readonly<Record<string, DslFieldSpec>> = {
  // Fan-out restriction; applies to every surface, so all four are supported.
  in: {
    kind: "surface",
    values: DSL_SURFACES,
    surfaces: {
      assets: { status: "exists", },
      chats: { status: "exists", },
      messages: { status: "exists", },
      characters: { status: "exists", },
    },
  },
  type: {
    kind: "text",
    surfaces: {
      assets: { status: "exists", values: ["image", "audio", "video", "model", "memory", "other",], },
      chats: { status: "exists", },
      messages: {
        status: "exists",
        values: [
          "text",
          "action",
          "narration",
          "system",
          "continuation",
          "music_link",
          "tool_result",
          "turn_skip",
          "job_status",
        ],
      },
      characters: { status: "exists", values: ["user", "character", "narrator", "system",], },
    },
  },
  mime: { kind: "text", surfaces: { assets: { status: "exists", }, }, },
  filename: { kind: "text", surfaces: { assets: { status: "exists", }, }, },
  ext: { kind: "text", surfaces: { assets: { status: "derived", }, }, },
  width: { kind: "number", surfaces: { assets: { status: "exists", }, }, },
  height: { kind: "number", surfaces: { assets: { status: "exists", }, }, },
  dims: { kind: "dims", surfaces: { assets: { status: "derived", }, }, },
  aspect: { kind: "number", surfaces: { assets: { status: "derived", }, }, },
  size: {
    kind: "number",
    units: { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, },
    surfaces: { assets: { status: "exists", }, },
  },
  duration: {
    kind: "number",
    units: { s: 1, m: 60, h: 3600, },
    surfaces: { assets: { status: "exists", }, },
  },
  created: {
    kind: "date",
    surfaces: {
      assets: { status: "exists", },
      chats: { status: "exists", },
      messages: { status: "exists", },
      characters: { status: "exists", },
    },
  },
  edited: {
    kind: "date",
    surfaces: {
      assets: { status: "missing", },
      chats: { status: "exists", },
      messages: { status: "exists", },
      characters: { status: "exists", },
    },
  },
  caption: { kind: "text", surfaces: { assets: { status: "exists", }, }, },
  owner: {
    kind: "text",
    surfaces: { assets: { status: "exists", }, characters: { status: "exists", }, },
  },
  "created-by": {
    kind: "text",
    surfaces: {
      assets: { status: "exists", },
      chats: { status: "exists", },
      characters: { status: "exists", },
    },
  },
  visibility: {
    kind: "text",
    surfaces: {
      assets: { status: "exists", values: ["private", "shared", "public",], },
      chats: { status: "exists", },
      messages: {
        status: "exists",
        values: ["visible", "hidden_by_user", "hidden_by_moderator", "auto_hidden", "redacted",],
      },
      characters: { status: "exists", values: ["private", "public",], },
    },
  },
  tag: { kind: "text", surfaces: { assets: { status: "exists", }, }, },
  license: { kind: "text", surfaces: { assets: { status: "exists", }, }, },
  hash: { kind: "text", surfaces: { assets: { status: "exists", }, }, },
  archived: {
    kind: "text",
    values: ["true", "false",],
    surfaces: { assets: { status: "exists", }, },
  },
  "belongs-to": { kind: "text", surfaces: { assets: { status: "derived", }, }, },
  "co-linked": { kind: "text", surfaces: { assets: { status: "derived", }, }, },
  mode: { kind: "text", surfaces: { chats: { status: "exists", }, }, },
  participant: {
    kind: "text",
    surfaces: { chats: { status: "exists", }, messages: { status: "exists", }, },
  },
  parent: {
    kind: "text",
    surfaces: { chats: { status: "exists", }, messages: { status: "exists", }, },
  },
  author: { kind: "text", surfaces: { messages: { status: "exists", }, }, },
  role: {
    kind: "text",
    values: ["user", "assistant", "character", "system",],
    surfaces: { messages: { status: "exists", }, },
  },
  "in-chat": { kind: "text", surfaces: { messages: { status: "exists", }, }, },
  model: { kind: "text", surfaces: { messages: { status: "exists", }, }, },
  provider: { kind: "text", surfaces: { messages: { status: "exists", }, }, },
  status: {
    kind: "text",
    values: ["sending", "confirmed", "failed", "partial", "rejected", "cancelled",],
    surfaces: { messages: { status: "exists", }, },
  },
  has: {
    kind: "text",
    surfaces: { messages: { status: "derived", }, characters: { status: "derived", }, },
  },
  name: { kind: "text", surfaces: { characters: { status: "exists", }, }, },
  desc: { kind: "text", surfaces: { characters: { status: "missing", }, }, },
  "edited-by": {
    kind: "text",
    surfaces: {
      assets: { status: "missing", },
      chats: { status: "missing", },
      messages: { status: "missing", },
      characters: { status: "missing", },
    },
  },
};

/** Alias → canonical field, optionally forcing a comparison operator. */
export interface DslAlias {
  field: string;
  operator?: DslOperator;
}

/** Aliases normalized by the parser; the registry itself stores canonical names only. */
export const DSL_ALIASES: Readonly<Record<string, DslAlias>> = {
  alt: { field: "caption", },
  sender: { field: "author", },
  updated: { field: "edited", },
  "linked-to": { field: "belongs-to", },
  character: { field: "participant", },
  before: { field: "created", operator: "lt", },
  after: { field: "created", operator: "gt", },
};

/** One parsed operand: text as typed plus the normalized form for numeric/date fields. */
export interface DslValue {
  raw: string;
  /** Set when the field kind is `number` (unit suffixes and `a/b` ratios applied). */
  number?: number;
  /** Set when the field kind is `date` — canonical `YYYY-MM-DD`. */
  date?: string;
}

/** One allowlisted field clause. */
export interface DslClause {
  /** Canonical registry name. */
  field: string;
  /** True when the clause carried a leading `-`. */
  negated: boolean;
  operator: DslOperator;
  /** One operand for `eq`/compares, two (`lo`, `hi`) for `range`. */
  values: DslValue[];
}

/** Additive, non-fatal parse notice. */
export interface DslNotice {
  code: DslNoticeCode;
  field?: string;
  surface?: DslSurface;
}

/** Result of {@link parseDsl}. */
export interface DslParseResult {
  /** `"plain"` ⇒ caller takes today's code path verbatim with the raw `q`. */
  mode: "plain" | "dsl";
  /** Positive free-text terms for the untouched FTS path (quotes collapsed). */
  terms: string[];
  /** Negated free-text terms, kept out of `terms` so FTS never ANDs them. */
  excludedTerms: string[];
  clauses: DslClause[];
  /** Surfaces to fan out to — all four unless `in:` narrows them. */
  surfaces: DslSurface[];
  notices: DslNotice[];
}

/** One token segment: a bare run or an unescaped quoted string. */
interface Segment {
  text: string;
  quoted: boolean;
}

/** One whitespace-delimited clause. */
interface Token {
  negated: boolean;
  segments: Segment[];
}

const FIELD_PREFIX = /^([a-z][a-z0-9-]*):([\s\S]*)$/;
const COMPARE_PREFIX = /^(>=|<=|>|<)([\s\S]*)$/;
const NUMBER = /^(\d+(?:\.\d+)?)([a-z]*)$/;
const RATIO = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DIMS = /^\d+x\d+$/;
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,];

const COMPARES: Readonly<Record<string, DslOperator>> = { ">=": "gte", ">": "gt", "<=": "lte", "<": "lt", };

/**
 * Split `q` into clauses of bare/quoted segments. Adjacent segments with no
 * whitespace between them join one value (`type:"my video"`). Returns null when
 * a quote is never closed — the caller then falls back to the plain path.
 * @param q - raw query text
 * @returns tokens, or null when a quote is unterminated
 */
function tokenize(q: string,): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  while (i < q.length) {
    if (/\s/.test(q.charAt(i,),)) {
      i += 1;
      continue;
    }

    const segments: Segment[] = [];
    while (i < q.length && !/\s/.test(q.charAt(i,),)) {
      if (q.charAt(i,) !== '"') {
        let text = "";
        while (i < q.length && !/\s/.test(q.charAt(i,),) && q.charAt(i,) !== '"') {
          text += q.charAt(i,);
          i += 1;
        }

        segments.push({ text, quoted: false, },);
        continue;
      }

      i += 1;
      let text = "";
      let closed = false;
      while (i < q.length) {
        const ch = q.charAt(i,);
        const next = q.charAt(i + 1,);
        // Escapes exist inside quotes only; a backslash elsewhere stays literal.
        if (ch === "\\" && (next === '"' || next === "\\")) {
          text += next;
          i += 2;
          continue;
        }

        if (ch === '"') {
          closed = true;
          i += 1;
          break;
        }

        text += ch;
        i += 1;
      }

      if (!closed) { return null; }
      segments.push({ text, quoted: true, },);
    }

    const head = segments[0];
    let negated = false;
    if (head && !head.quoted && head.text.startsWith("-",)) {
      negated = true;
      const rest = head.text.slice(1,);
      if (rest.length === 0) { segments.shift(); }
      else { head.text = rest; }
    }

    tokens.push({ negated, segments, },);
  }

  return tokens;
}

/**
 * Parse one operand of a numeric or date field.
 * @param spec - registry entry
 * @param raw - operand text as typed
 * @returns the operand, or null when it is not a valid number/date for this field
 */
function parseOperand(spec: DslFieldSpec, raw: string,): DslValue | null {
  if (spec.kind === "date") {
    const m = DATE.exec(raw,);
    if (!m) { return null; }
    const year = Number(m[1],);
    const month = Number(m[2],);
    const day = Number(m[3],);
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const maxDay = month === 2 ? (leap ? 29 : 28) : MONTH_DAYS[month - 1] ?? 0;
    if (day < 1 || day > maxDay) { return null; }
    return { raw, date: raw, };
  }

  const text = raw.toLowerCase();
  const ratio = RATIO.exec(text,);
  if (ratio) {
    const divisor = Number(ratio[2],);
    if (divisor === 0) { return null; }
    const value = Number(ratio[1],) / divisor;
    return Number.isFinite(value,) ? { raw, number: value, } : null;
  }

  const m = NUMBER.exec(text,);
  if (!m) { return null; }
  const suffix = m[2] ?? "";
  let factor = 1;
  if (suffix.length > 0) {
    const unit = spec.units?.[suffix];
    if (unit === undefined) { return null; }
    factor = unit;
  }

  const value = Number(m[1],) * factor;
  // Overflow/NaN is a `bad-range`, never a silent coercion (plan A §5).
  if (!Number.isFinite(value,) || Math.abs(value,) > Number.MAX_SAFE_INTEGER) { return null; }
  return { raw, number: value, };
}

/**
 * Turn one recognized field clause into a clause or the notice that replaced it.
 * @param spec - registry entry for the canonical field
 * @param field - canonical field name
 * @param negated - leading `-`
 * @param text - unescaped value text
 * @param aliasOperator - operator forced by the alias (`before:`/`after:`)
 * @returns the clause, or a notice (`bad-range` / `unresolved-value`)
 */
function buildClause(
  spec: DslFieldSpec,
  field: string,
  negated: boolean,
  text: string,
  aliasOperator: DslOperator | undefined,
): DslClause | DslNotice {
  if (spec.kind === "number" || spec.kind === "date") {
    const rangeAt = text.indexOf("..",);
    if (rangeAt >= 0) {
      const lo = parseOperand(spec, text.slice(0, rangeAt,),);
      const hi = parseOperand(spec, text.slice(rangeAt + 2,),);
      const reversed = (lo?.number !== undefined && hi?.number !== undefined && lo.number > hi.number) ||
        (lo?.date !== undefined && hi?.date !== undefined && lo.date > hi.date);

      if (!lo || !hi || reversed) { return { code: "bad-range", field, }; }
      return { field, negated, operator: "range", values: [lo, hi,], };
    }

    const compare = COMPARE_PREFIX.exec(text,);
    const operator = compare ? COMPARES[compare[1] ?? ""] ?? "eq" : aliasOperator ?? "eq";
    const value = parseOperand(spec, compare ? compare[2] ?? "" : text,);
    if (!value) { return { code: "bad-range", field, }; }
    return { field, negated, operator, values: [value,], };
  }

  if (spec.kind === "dims") {
    const dims = text.toLowerCase();
    if (!DIMS.test(dims,)) { return { code: "unresolved-value", field, }; }
    return { field, negated, operator: "eq", values: [{ raw: dims, },], };
  }

  if (spec.values) {
    const canonical = spec.values.find((v,) => v.toLowerCase() === text.toLowerCase());
    if (canonical === undefined) { return { code: "unresolved-value", field, }; }
    return { field, negated, operator: "eq", values: [{ raw: canonical, },], };
  }

  return { field, negated, operator: aliasOperator ?? "eq", values: [{ raw: text, },], };
}

/**
 * X-5: duplicate `in:` axes conflict — the LAST one wins, earlier ones are
 * dropped in place, and the caller is told instead of getting a silent
 * intersection of every scope clause.
 * @param clauses - parsed clauses, mutated in place
 * @param notices - additive notice sink
 */
function dedupeScopeClauses(clauses: DslClause[], notices: DslNotice[],): void {
  const scopeClauses = clauses.filter((clause,) => clause.field === "in");
  if (scopeClauses.length < 2) { return; }

  notices.push({ code: "conflicting-scope", field: "in", },);
  const winner = scopeClauses[scopeClauses.length - 1];
  for (let index = clauses.length - 1; index >= 0; index -= 1) {
    const clause = clauses[index];
    if (clause?.field === "in" && clause !== winner) { clauses.splice(index, 1,); }
  }
}

/**
 * Parse an omni-search query into free-text terms, field clauses and notices.
 *
 * Pure and total: never throws, never signals a 400. `mode` is `"plain"` unless
 * at least one allowlisted field clause survived, in which case the caller may
 * strip the clauses and fan out per {@link DslParseResult.surfaces}.
 * @param q - raw query text (the route's maxLength cap is enforced upstream)
 * @returns terms, clauses, surfaces and notices
 */
export function parseDsl(q: string,): DslParseResult {
  const notices: DslNotice[] = [];
  const clauses: DslClause[] = [];
  const terms: string[] = [];
  const excludedTerms: string[] = [];
  const unknownFields: string[] = [];
  const entries: Array<{ text: string; negated: boolean; unknown: boolean }> = [];
  let surfaces: DslSurface[] = [...DSL_SURFACES,];

  const tokens = tokenize(q,);
  if (tokens === null) {
    return { mode: "plain", terms, excludedTerms, clauses, surfaces, notices: [{ code: "malformed", },], };
  }

  let clauseCount = 0;
  let fieldCount = 0;
  let capHit = false;
  for (const token of tokens) {
    if (clauseCount >= DSL_MAX_CLAUSES) {
      capHit = true;
      break;
    }

    clauseCount += 1;
    const head = token.segments[0];
    const match = head && !head.quoted ? FIELD_PREFIX.exec(head.text,) : null;
    const valueText = match
      ? (match[2] ?? "") + token.segments.slice(1,).map((s,) => s.text).join("",)
      : "";

    const text = token.segments.map((s,) => s.text).join("",);
    // A field-shaped clause needs a value; `type:` alone stays plain text.
    if (match && valueText.length > 0) {
      const name = match[1] ?? "";
      const alias = DSL_ALIASES[name];
      const canonical = alias?.field ?? name;
      const spec = DSL_FIELDS[canonical];
      if (!spec) {
        // Unknown field: plain text unless another clause puts us in DSL mode.
        unknownFields.push(name,);
        entries.push({ text, negated: token.negated, unknown: true, },);
        continue;
      }

      if (fieldCount >= DSL_MAX_FIELD_CLAUSES) {
        capHit = true;
        continue;
      }

      fieldCount += 1;
      if (valueText.length > DSL_MAX_VALUE_LENGTH) {
        notices.push({ code: "clause-cap", field: canonical, },);
        continue;
      }

      const outcome = buildClause(spec, canonical, token.negated, valueText, alias?.operator,);
      if ("code" in outcome) { notices.push(outcome,); }
      else { clauses.push(outcome,); }

      continue;
    }

    if (text.length === 0) { continue; }
    entries.push({ text, negated: token.negated, unknown: false, },);
  }

  if (capHit) { notices.push({ code: "clause-cap", },); }

  dedupeScopeClauses(clauses, notices,);

  for (const clause of clauses) {
    if (clause.field !== "in") { continue; }
    const wanted = clause.values[0]?.raw;
    surfaces = clause.negated ? surfaces.filter((s,) => s !== wanted) : surfaces.filter((s,) => s === wanted);
  }

  for (const clause of clauses) {
    const support = DSL_FIELDS[clause.field]?.surfaces;
    for (const surface of surfaces) {
      const entry = support?.[surface];
      if (!entry || entry.status === "missing") {
        notices.push({ code: "unsupported-field", field: clause.field, surface, },);
      }
    }
  }

  const mode = clauses.length > 0 ? "dsl" : "plain";
  if (mode === "dsl") {
    for (const field of unknownFields) { notices.push({ code: "unknown-field", field, },); }
  }

  for (const entry of entries) {
    // Unknown fields stay plain text in plain mode; DSL mode ignores them.
    if (entry.unknown && mode === "dsl") { continue; }
    if (entry.negated) { excludedTerms.push(entry.text,); }
    else { terms.push(entry.text,); }
  }

  return { mode, terms, excludedTerms, clauses, surfaces, notices, };
}
