// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Omni-search DSL parser + field registry (U1, slice A §3/§4).
 *
 * Pure and total: malformed user input never throws — it yields structured
 * `notices` and, for an unterminated quote, a whole-query plain fallback.
 * A query with zero allowlisted field clauses parses as `{ mode: "plain" }`;
 * the route (U3) then takes today's code path byte-identically (A §0).
 * This module performs no I/O and no route integration.
 */

export type DslSurface = "chats" | "messages" | "assets" | "characters";

export type DslNoticeCode =
  | "unknown-field"
  | "unsupported-field"
  | "bad-range"
  | "malformed"
  | "clause-cap"
  | "unresolved-value"
  | "conflicting-scope";

export interface DslNotice {
  code: DslNoticeCode;
  field?: string;
  surface?: DslSurface;
}

export type DslOp = "eq" | "gt" | "ge" | "lt" | "le";

export type DslValueKind =
  | "surface"
  | "word"
  | "text"
  | "user-ref"
  | "actor-ref"
  | "chat-ref"
  | "id-or-name"
  | "has"
  | "boolean"
  | "number"
  | "size"
  | "duration"
  | "date"
  | "dims"
  | "aspect"
  | "relation"
  | "relation-asset";

export type DslFieldStatus = "exists" | "derived" | "missing";

export interface DslFieldSpec {
  /** Canonical DSL name (aliases normalize to this). */
  name: string;
  aliases?: readonly string[];
  /** Surfaces the field applies to; empty = known but unsupported everywhere. */
  surfaces: readonly DslSurface[];
  valueKind: DslValueKind;
  operators: readonly DslOp[];
  range: boolean;
  status: DslFieldStatus;
  /** Static suggestion vocab where the value set is closed (slice B/U8). */
  vocab?: readonly string[];
  /** For `belongs-to`: entity types accepted in name form (O-4). */
  nameFormTargets?: readonly string[];
}

const ALL_SURFACES: readonly DslSurface[] = ["chats", "messages", "assets", "characters",];

export const DSL_FIELDS: readonly DslFieldSpec[] = [
  {
    name: "in",
    surfaces: ALL_SURFACES,
    valueKind: "surface",
    operators: ["eq",],
    range: false,
    status: "exists",
    vocab: ["everywhere", "chats", "messages", "assets", "characters",],
  },
  {
    name: "type",
    surfaces: ALL_SURFACES,
    valueKind: "word",
    operators: ["eq",],
    range: false,
    status: "exists",
  },
  { name: "mode", surfaces: ["chats",], valueKind: "word", operators: ["eq",], range: false, status: "exists", },
  { name: "mime", surfaces: ["assets",], valueKind: "word", operators: ["eq",], range: false, status: "exists", },
  { name: "filename", surfaces: ["assets",], valueKind: "text", operators: ["eq",], range: false, status: "exists", },
  { name: "ext", surfaces: ["assets",], valueKind: "text", operators: ["eq",], range: false, status: "derived", },
  {
    name: "width",
    surfaces: ["assets",],
    valueKind: "number",
    operators: ["eq", "gt", "ge", "lt", "le",],
    range: true,
    status: "exists",
  },
  {
    name: "height",
    surfaces: ["assets",],
    valueKind: "number",
    operators: ["eq", "gt", "ge", "lt", "le",],
    range: true,
    status: "exists",
  },
  { name: "dims", surfaces: ["assets",], valueKind: "dims", operators: ["eq",], range: false, status: "derived", },
  {
    name: "aspect",
    surfaces: ["assets",],
    valueKind: "aspect",
    operators: ["eq", "gt", "ge", "lt", "le",],
    range: false,
    status: "derived",
  },
  {
    name: "size",
    surfaces: ["assets",],
    valueKind: "size",
    operators: ["eq", "gt", "ge", "lt", "le",],
    range: true,
    status: "exists",
  },
  {
    name: "duration",
    surfaces: ["assets",],
    valueKind: "duration",
    operators: ["eq", "gt", "ge", "lt", "le",],
    range: true,
    status: "exists",
  },
  {
    name: "created",
    aliases: ["before", "after",],
    surfaces: ALL_SURFACES,
    valueKind: "date",
    operators: ["eq", "gt", "ge", "lt", "le",],
    range: true,
    status: "exists",
  },
  {
    name: "edited",
    surfaces: ["chats", "messages", "characters",],
    valueKind: "date",
    operators: ["eq", "gt", "ge", "lt", "le",],
    range: true,
    status: "exists",
  },
  { name: "edited-by", surfaces: [], valueKind: "text", operators: ["eq",], range: false, status: "missing", },
  {
    name: "caption",
    aliases: ["alt",],
    surfaces: ["assets",],
    valueKind: "text",
    operators: ["eq",],
    range: false,
    status: "exists",
  },
  {
    name: "owner",
    surfaces: ["assets", "characters",],
    valueKind: "user-ref",
    operators: ["eq",],
    range: false,
    status: "exists",
  },
  {
    name: "created-by",
    surfaces: ["chats", "assets", "characters",],
    valueKind: "user-ref",
    operators: ["eq",],
    range: false,
    status: "exists",
  },
  {
    name: "visibility",
    surfaces: ALL_SURFACES,
    valueKind: "word",
    operators: ["eq",],
    range: false,
    status: "exists",
  },
  { name: "tag", surfaces: ["assets",], valueKind: "text", operators: ["eq",], range: false, status: "exists", },
  { name: "license", surfaces: ["assets",], valueKind: "word", operators: ["eq",], range: false, status: "exists", },
  { name: "hash", surfaces: ["assets",], valueKind: "word", operators: ["eq",], range: false, status: "exists", },
  {
    name: "archived",
    surfaces: ["assets",],
    valueKind: "boolean",
    operators: ["eq",],
    range: false,
    status: "exists",
    vocab: ["true", "false",],
  },
  {
    name: "belongs-to",
    aliases: ["linked-to",],
    surfaces: ["assets",],
    valueKind: "relation",
    operators: ["eq",],
    range: false,
    status: "exists",
    // O-4: name form v1 only for these; any other target → unsupported-field.
    nameFormTargets: ["chat", "actor", "message", "asset",],
  },
  {
    name: "co-linked",
    surfaces: ["assets",],
    valueKind: "relation-asset",
    operators: ["eq",],
    range: false,
    status: "derived",
  },
  {
    name: "participant",
    aliases: ["character",],
    surfaces: ["chats", "messages",],
    valueKind: "actor-ref",
    operators: ["eq",],
    range: false,
    status: "exists",
  },
  {
    name: "parent",
    surfaces: ["chats", "messages",],
    valueKind: "id-or-name",
    operators: ["eq",],
    range: false,
    status: "exists",
  },
  {
    name: "author",
    aliases: ["sender",],
    surfaces: ["messages",],
    valueKind: "actor-ref",
    operators: ["eq",],
    range: false,
    status: "exists",
  },
  { name: "role", surfaces: ["messages",], valueKind: "word", operators: ["eq",], range: false, status: "exists", },
  {
    name: "in-chat",
    surfaces: ["messages",],
    valueKind: "chat-ref",
    operators: ["eq",],
    range: false,
    status: "exists",
  },
  {
    name: "has",
    surfaces: ["messages", "characters",],
    valueKind: "has",
    operators: ["eq",],
    range: false,
    status: "derived",
    vocab: ["media", "link", "avatar",],
  },
  { name: "model", surfaces: ["messages",], valueKind: "word", operators: ["eq",], range: false, status: "exists", },
  { name: "provider", surfaces: ["messages",], valueKind: "word", operators: ["eq",], range: false, status: "exists", },
  { name: "status", surfaces: ["messages",], valueKind: "word", operators: ["eq",], range: false, status: "exists", },
  { name: "name", surfaces: ["characters",], valueKind: "text", operators: ["eq",], range: false, status: "exists", },
];

/** Canonical name and every alias → spec. Single lookup source for U3/U7/U8. */
export const DSL_FIELD_BY_NAME: ReadonlyMap<string, DslFieldSpec> = new Map(
  DSL_FIELDS.flatMap((
    spec,
  ) => [[spec.name, spec,] as const, ...(spec.aliases ?? []).map((a,) => [a, spec,] as const),]),
);

export type DslValue =
  | { kind: "text"; text: string }
  | { kind: "word"; word: string }
  | { kind: "surface"; surface: DslSurface | "everywhere" }
  | { kind: "number"; op: DslOp; value: number }
  | { kind: "range"; lo: number; hi: number }
  | { kind: "date"; op: DslOp; date: string }
  | { kind: "date-range"; lo: string; hi: string }
  | { kind: "dims"; width: number; height: number }
  | { kind: "aspect"; op: DslOp; numerator: number; denominator: number }
  | { kind: "boolean"; value: boolean }
  | { kind: "relation"; target: string; form: "name" | "id"; value: string };

export type DslClause =
  | { type: "term"; negated: boolean; text: string; phrase: boolean }
  | { type: "field"; field: string; negated: boolean; value: DslValue; raw: string };

export type DslParseResult =
  | { mode: "plain"; notices: DslNotice[] }
  | {
    mode: "dsl";
    clauses: DslClause[];
    /** Non-negated free terms/phrases, inner text, in order (FTS input). */
    terms: string[];
    /** Resolved `in:` surface (duplicate `in:` = last wins, X-5). */
    surface?: DslSurface | "everywhere";
    notices: DslNotice[];
  };

/** A §3 caps. `q` itself is capped by the route schema (OD-21: ≤500). */
export const DSL_MAX_FIELD_CLAUSES = 8;
export const DSL_MAX_CLAUSES = 16;
export const DSL_MAX_VALUE_CHARS = 100;

const FIELD_TOKEN = /^([a-z][a-z0-9-]*):([\s\S]*)$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const NUM_RE = /^\d+(\.\d+)?$/;
const SURFACES: readonly string[] = ["everywhere", "chats", "messages", "assets", "characters",];
const HAS_VALUES: readonly string[] = ["media", "link", "avatar",];

interface RawToken {
  text: string;
  negated: boolean;
}

/**
 * Split on whitespace outside quotes. Escapes (`\"`, `\\`) apply only inside
 * quotes; a backslash elsewhere is literal. Returns null on unterminated quote.
 * @param q
 * @returns {RawToken[] | null}
 */
function tokenize(q: string,): RawToken[] | null {
  const tokens: RawToken[] = [];
  let i = 0;
  while (i < q.length) {
    while (i < q.length && /\s/.test(q[i]!,)) { i++; }
    if (i >= q.length) { break; }
    let negated = false;
    if (q[i] === "-" && i + 1 < q.length && !/\s/.test(q[i + 1]!,)) {
      negated = true;
      i++;
    }

    const start = i;
    let inQuote = false;
    while (i < q.length) {
      const ch = q[i]!;
      if (inQuote && ch === "\\" && i + 1 < q.length && (q[i + 1] === '"' || q[i + 1] === "\\")) {
        i += 2;
        continue;
      }

      if (ch === '"') { inQuote = !inQuote; }
      else if (!inQuote && /\s/.test(ch,)) { break; }

      i++;
    }

    if (inQuote) { return null; }
    tokens.push({ text: q.slice(start, i,), negated, },);
  }

  return tokens;
}

/**
 * Unquote a fully-quoted string (`\"`/`\\` escapes only).
 * Returns null when the text is not exactly one quoted string.
 * @param raw
 * @returns {string | null}
 */
function unquote(raw: string,): string | null {
  if (!raw.startsWith('"',)) { return null; }
  let out = "";
  let i = 1;
  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === "\\" && i + 1 < raw.length && (raw[i + 1] === '"' || raw[i + 1] === "\\")) {
      out += raw[i + 1];
      i += 2;
      continue;
    }

    if (ch === '"') { return i === raw.length - 1 ? out : null; }
    out += ch;
    i++;
  }

  return null;
}

const OP_PREFIX: readonly (readonly [string, DslOp,])[] = [[">=", "ge",], ["<=", "le",], [">", "gt",], ["<", "lt",],];

/**
 * @param raw
 * @returns {{ op: DslOp; rest: string }}
 */
function splitOp(raw: string,): { op: DslOp; rest: string } {
  for (const [prefix, op,] of OP_PREFIX) {
    if (raw.startsWith(prefix,)) { return { op, rest: raw.slice(prefix.length,), }; }
  }

  return { op: "eq", rest: raw, };
}

/**
 * @param raw
 * @returns {number | null}
 */
function parsePlainNumber(raw: string,): number | null {
  if (!NUM_RE.test(raw,)) { return null; }
  const n = Number(raw,);
  return Number.isSafeInteger(n,) || (Number.isFinite(n,) && n <= Number.MAX_SAFE_INTEGER) ? n : null;
}

const SIZE_UNITS: Readonly<Record<string, number>> = { kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4, };

/**
 * @param raw
 * @returns {number | null}
 */
function parseSize(raw: string,): number | null {
  const m = /^(\d+(?:\.\d+)?)([a-z]*)$/i.exec(raw,);
  if (!m) { return null; }
  const unit = m[2]!.toLowerCase();
  const mult = unit === "" || unit === "b" ? 1 : SIZE_UNITS[unit];
  if (mult === undefined) { return null; }
  const n = Number(m[1],) * mult;
  return Number.isFinite(n,) && n <= Number.MAX_SAFE_INTEGER ? n : null;
}

/**
 * @param raw
 * @returns {number | null}
 */
function parseDuration(raw: string,): number | null {
  const m = /^(\d+(?:\.\d+)?)([smh])?$/i.exec(raw,);
  if (!m) { return null; }
  const mult = m[2]?.toLowerCase() === "m" ? 60 : m[2]?.toLowerCase() === "h" ? 3600 : 1;
  const n = Number(m[1],) * mult;
  return Number.isFinite(n,) && n <= Number.MAX_SAFE_INTEGER ? n : null;
}

/**
 * Strict `YYYY-MM-DD` with real-calendar validation.
 * @param raw
 * @returns {string | null}
 */
function parseDate(raw: string,): string | null {
  const m = DATE_RE.exec(raw,);
  if (!m) { return null; }
  const y = Number(m[1],);
  const mo = Number(m[2],);
  const d = Number(m[3],);
  if (mo < 1 || mo > 12 || d < 1) { return null; }
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31,][mo - 1]!;
  return d <= daysInMonth ? raw : null;
}

type ValueParse = { ok: true; value: DslValue } | { ok: false; notice: DslNotice };

/**
 * @param spec
 * @param rawFieldName field name as typed (alias detection for before:/after:)
 * @param text unquoted value text
 * @returns {ValueParse}
 */
function parseValue(spec: DslFieldSpec, rawFieldName: string, text: string,): ValueParse {
  const bad = (): ValueParse => ({ ok: false, notice: { code: "bad-range", field: spec.name, }, });
  switch (spec.valueKind) {
    case "surface": {
      if (!SURFACES.includes(text,)) {
        return { ok: false, notice: { code: "malformed", field: "in", }, };
      }

      return { ok: true, value: { kind: "surface", surface: text as DslSurface | "everywhere", }, };
    }

    case "text":
    case "user-ref":
    case "actor-ref":
    case "chat-ref":
    case "id-or-name":
      return text === "" ? bad() : { ok: true, value: { kind: "text", text, }, };
    case "word":
      return text === "" ? bad() : { ok: true, value: { kind: "word", word: text, }, };
    case "has":
      return HAS_VALUES.includes(text,) ? { ok: true, value: { kind: "word", word: text, }, } : bad();
    case "boolean": {
      const t = text.toLowerCase();
      if (t === "true" || t === "yes") { return { ok: true, value: { kind: "boolean", value: true, }, }; }
      if (t === "false" || t === "no") { return { ok: true, value: { kind: "boolean", value: false, }, }; }
      return bad();
    }

    case "number":
    case "size":
    case "duration": {
      const parseOne = spec.valueKind === "number"
        ? parsePlainNumber
        : spec.valueKind === "size"
        ? parseSize
        : parseDuration;

      const { op, rest, } = splitOp(text,);
      if (op === "eq" && rest.includes("..",)) {
        const [loRaw, hiRaw, ...extra] = rest.split("..",);
        if (extra.length > 0 || loRaw === undefined || hiRaw === undefined) { return bad(); }
        const lo = parseOne(loRaw,);
        const hi = parseOne(hiRaw,);
        if (lo === null || hi === null || lo > hi) { return bad(); }
        return { ok: true, value: { kind: "range", lo, hi, }, };
      }

      const n = parseOne(rest,);
      return n === null ? bad() : { ok: true, value: { kind: "number", op, value: n, }, };
    }

    case "date": {
      const forced: DslOp | null = rawFieldName === "before" ? "lt" : rawFieldName === "after" ? "gt" : null;
      if (forced !== null) {
        const d = parseDate(text,);
        return d === null ? bad() : { ok: true, value: { kind: "date", op: forced, date: d, }, };
      }

      const { op, rest, } = splitOp(text,);
      if (op === "eq" && rest.includes("..",)) {
        const [loRaw, hiRaw, ...extra] = rest.split("..",);
        if (extra.length > 0 || loRaw === undefined || hiRaw === undefined) { return bad(); }
        const lo = parseDate(loRaw,);
        const hi = parseDate(hiRaw,);
        if (lo === null || hi === null || lo > hi) { return bad(); }
        return { ok: true, value: { kind: "date-range", lo, hi, }, };
      }

      const d = parseDate(rest,);
      return d === null ? bad() : { ok: true, value: { kind: "date", op, date: d, }, };
    }

    case "dims": {
      const m = /^(\d+)x(\d+)$/.exec(text,);
      if (!m) { return bad(); }
      const width = Number(m[1],);
      const height = Number(m[2],);
      return width > 0 && height > 0 && Number.isSafeInteger(width,) && Number.isSafeInteger(height,)
        ? { ok: true, value: { kind: "dims", width, height, }, }
        : bad();
    }

    case "aspect": {
      const { op, rest, } = splitOp(text,);
      const m = /^(\d+)\/(\d+)$/.exec(rest,);
      if (!m) { return bad(); }
      const numerator = Number(m[1],);
      const denominator = Number(m[2],);
      return denominator > 0 && Number.isSafeInteger(numerator,) && Number.isSafeInteger(denominator,)
        ? { ok: true, value: { kind: "aspect", op, numerator, denominator, }, }
        : bad();
    }

    case "relation": {
      const m = /^([a-z][a-z0-9_-]*)([:=])([\s\S]+)$/.exec(text,);
      if (!m) { return { ok: false, notice: { code: "malformed", field: spec.name, }, }; }
      const target = m[1]!;
      const form: "name" | "id" = m[2] === "=" ? "id" : "name";
      let value = m[3]!;
      if (value.startsWith('"',)) {
        const unq = unquote(value,);
        if (unq === null) { return { ok: false, notice: { code: "malformed", field: spec.name, }, }; }
        value = unq;
      }

      if (!(spec.nameFormTargets ?? []).includes(target,)) {
        return { ok: false, notice: { code: "unsupported-field", field: spec.name, }, };
      }

      if (form === "id" && !UUID_RE.test(value,)) { return bad(); }
      return { ok: true, value: { kind: "relation", target, form, value, }, };
    }

    case "relation-asset": {
      const m = /^(?:asset[:=])?([\s\S]+)$/.exec(text,);
      if (!m) { return bad(); }
      const value = m[1]!;
      const form: "name" | "id" = UUID_RE.test(value,) ? "id" : "name";
      return { ok: true, value: { kind: "relation", target: "asset", form, value, }, };
    }
  }
}

/**
 * Parse a raw omni-search query into plain-vs-DSL (slice A §3/§4).
 * Unterminated quote → plain fallback + `malformed` notice. Zero
 * allowlisted field clauses → plain (route takes today's path verbatim).
 * @param q
 * @returns {DslParseResult}
 */
export function parseDsl(q: string,): DslParseResult {
  const tokens = tokenize(q,);
  if (tokens === null) {
    return { mode: "plain", notices: [{ code: "malformed", },], };
  }

  interface PendingField {
    spec: DslFieldSpec;
    rawName: string;
    text: string;
    negated: boolean;
    raw: string;
  }
  const pendingFields: PendingField[] = [];
  const pendingTerms: { text: string; negated: boolean; phrase: boolean }[] = [];
  const unknownFields: string[] = [];

  for (const tok of tokens) {
    const phrase = unquote(tok.text,);
    if (phrase !== null) {
      pendingTerms.push({ text: phrase, negated: tok.negated, phrase: true, },);
      continue;
    }

    const fm = FIELD_TOKEN.exec(tok.text,);
    if (fm) {
      const [, rawName, rest,] = fm;
      const spec = DSL_FIELD_BY_NAME.get(rawName!,);
      if (spec) {
        let text = rest!;
        if (text.startsWith('"',)) {
          const unq = unquote(text,);
          if (unq === null) {
            // Trailing junk after the closing quote: keep the literal rest.
            text = rest!;
          } else {
            text = unq;
          }
        }

        pendingFields.push({ spec, rawName: rawName!, text, negated: tok.negated, raw: tok.text, },);
        continue;
      }

      unknownFields.push(rawName!,);
      pendingTerms.push({ text: tok.text, negated: tok.negated, phrase: false, },);
      continue;
    }

    pendingTerms.push({ text: tok.text, negated: tok.negated, phrase: false, },);
  }

  if (pendingFields.length === 0) {
    return { mode: "plain", notices: [], };
  }

  const notices: DslNotice[] = [];
  for (const name of unknownFields) {
    notices.push({ code: "unknown-field", field: name, },);
  }

  // Terms typed as unknown field clauses are dropped in DSL mode (A §3):
  // they were parked in pendingTerms above; remove them by raw name match.
  const unknownSet = new Set(unknownFields,);
  const keptTerms = pendingTerms.filter((t,) => {
    const fm = FIELD_TOKEN.exec(t.text,);
    return !(fm && unknownSet.has(fm[1]!,) && !DSL_FIELD_BY_NAME.has(fm[1]!,));
  },);

  const clauses: DslClause[] = [];
  let surface: DslSurface | "everywhere" | undefined;
  let inCount = 0;
  let fieldCount = 0;
  let capNoticed = false;
  const capNotice = (): void => {
    if (!capNoticed) {
      notices.push({ code: "clause-cap", },);
      capNoticed = true;
    }
  };

  for (const f of pendingFields) {
    if (f.text.length > DSL_MAX_VALUE_CHARS || fieldCount >= DSL_MAX_FIELD_CLAUSES) {
      capNotice();
      continue;
    }

    fieldCount++;
    const parsed = parseValue(f.spec, f.rawName, f.text,);
    if (!parsed.ok) {
      notices.push(parsed.notice,);
      continue;
    }

    if (f.spec.name === "in") {
      if (!f.negated) {
        inCount++;
        if (parsed.value.kind === "surface") { surface = parsed.value.surface; }
      }

      continue;
    }

    if (clauses.length + keptTerms.length >= DSL_MAX_CLAUSES) {
      capNotice();
      continue;
    }

    clauses.push({ type: "field", field: f.spec.name, negated: f.negated, value: parsed.value, raw: f.raw, },);
  }

  if (inCount > 1) {
    notices.push({ code: "conflicting-scope", field: "in", },);
  }

  // Total-clause cap across terms + fields (terms beyond the cap drop).
  const room = Math.max(0, DSL_MAX_CLAUSES - clauses.length,);
  const finalTerms = keptTerms.slice(0, room,);
  if (finalTerms.length < keptTerms.length) { capNotice(); }

  const ordered: DslClause[] = [
    ...finalTerms.map((t,) => ({ type: "term" as const, negated: t.negated, text: t.text, phrase: t.phrase, })),
    ...clauses.filter((c,) => c.type === "field"),
  ];

  const terms = finalTerms.filter((t,) => !t.negated).map((t,) => t.text);

  return {
    mode: "dsl",
    clauses: ordered,
    terms,
    ...(surface === undefined ? {} : { surface, }),
    notices,
  };
}
