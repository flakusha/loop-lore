// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Frontend API-call collection: fetch-shaped calls in TS and hx-* attributes
 * in HTML partials.
 */

import { readFileSync, } from "node:fs";
import path from "node:path";
import { callExtent, type FeCall, lineOf, norm, ROOT, walk, } from "./shared";

const FE_DIRS = ["src/frontend", "src/components", "src/views", "src/partials",];
const QUOTE_MARKS: Record<string, true> = { '"': true, "'": true, "`": true, };
const HTTP_METHODS: Record<string, true> = { GET: true, POST: true, PUT: true, PATCH: true, DELETE: true, };
const TS_CALL_RE = /\b(fetchWorldJson|feFetch|apiFetch|safeFetch|fetch)\b(?:\s*<[^()]*>)?\s*\(/g;

type Resolved = { raw: string; cond: string | null; polarity: boolean };
type MethodHit = { method: string; cond: string | null; polarity: boolean };

function qsKeys(raw: string,): string[] {
  const q = raw.split("?",)[1];
  if (!q) { return []; }
  return q.split("&",).map((p,) => p.split("=",)[0]?.trim() ?? "").filter((k,) => k && !k.includes("${",));
}

function feCall(method: string, raw: string, rel: string, line: number, bodyKeys: string[],): FeCall {
  return { method, path: norm(raw,), raw: raw.slice(0, 90,), file: rel, line, bodyKeys, queryKeys: qsKeys(raw,), };
}

function skipQuoted(src: string, i: number,): number {
  const q = src[i] ?? "";
  let j = i + 1;
  while (j < src.length) {
    const ch = src[j] ?? "";
    if (ch === "\\") {
      j += 2;
      continue;
    }
    if (q === "`" && ch === "$" && src[j + 1] === "{") {
      j = matchClose(src, j + 1, "{", "}",) + 1;
      continue;
    }
    if (ch === q) { return j + 1; }
    j++;
  }
  return j;
}

function matchClose(src: string, start: number, open: string, close: string,): number {
  let depth = 0;
  for (let i = start; i < src.length;) {
    const ch = src[i] ?? "";
    if (QUOTE_MARKS[ch]) {
      i = skipQuoted(src, i,);
      continue;
    }
    if (ch === open) { depth++; }
    else if (ch === close && --depth === 0) { return i; }
    i++;
  }
  return src.length;
}

function splitTop(s: string, sep: string,): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length;) {
    const ch = s[i] ?? "";
    if (QUOTE_MARKS[ch]) {
      i = skipQuoted(s, i,);
      continue;
    }
    if (ch === "(" || ch === "{" || ch === "[") { depth++; }
    else if (ch === ")" || ch === "}" || ch === "]") { depth--; }
    else if (ch === sep && depth === 0) {
      out.push(s.slice(start, i,),);
      start = i + 1;
    }
    i++;
  }
  out.push(s.slice(start,),);
  return out;
}

function splitArgs(src: string, open: number,): string[] {
  const close = matchClose(src, open, "(", ")",);
  return splitTop(src.slice(open + 1, close,), ",",).map((a,) => a.trim()).filter((a,) => a !== "");
}

function splitTernary(s: string,): [string, string, string,] | null {
  let depth = 0;
  let q = 0;
  let at = -1;
  for (let i = 0; i < s.length;) {
    const ch = s[i] ?? "";
    if (QUOTE_MARKS[ch]) {
      i = skipQuoted(s, i,);
      continue;
    }
    if ("({[".includes(ch,)) { depth++; }
    else if (")}]".includes(ch,)) { depth--; }
    const prev = s[i - 1] ?? "";
    const next = s[i + 1] ?? "";
    if (depth === 0 && ch === "?" && prev !== "?" && next !== "." && next !== "?") {
      q++;
      if (at < 0) { at = i; }
    }
    if (depth === 0 && ch === ":" && at >= 0 && --q === 0) {
      return [s.slice(0, at,).trim(), s.slice(at + 1, i,).trim(), s.slice(i + 1,).trim(),];
    }
    i++;
  }
  return null;
}

function isQuoted(e: string,): boolean {
  const q = e[0] ?? "";
  return (q === '"' || q === "'" || q === "`") && e.length >= 2 && e[e.length - 1] === q &&
    skipQuoted(e, 0,) === e.length;
}

function readValue(src: string, start: number,): string {
  let depth = 0;
  for (let i = start; i < src.length;) {
    const ch = src[i] ?? "";
    if (QUOTE_MARKS[ch]) {
      i = skipQuoted(src, i,);
      continue;
    }
    if (ch === "(" || ch === "{" || ch === "[") { depth++; }
    else if (")}]".includes(ch,)) {
      if (depth === 0) { return src.slice(start, i,).trim(); }
      depth--;
    } else if (depth === 0 && (ch === ";" || ch === ",")) { return src.slice(start, i,).trim(); }
    i++;
  }
  return src.slice(start,).trim();
}

function pathSafe(raw: string,): boolean {
  const p = raw.split("?",)[0] ?? "";
  return !/(^|[^/])\$\{/.test(p.slice(Math.max(0, p.indexOf("/api",),),),);
}

function openBlocks(src: string, upto: number,): number[] {
  const st: number[] = [];
  for (let i = 0; i < upto;) {
    const ch = src[i] ?? "";
    if (QUOTE_MARKS[ch]) {
      i = skipQuoted(src, i,);
      continue;
    }
    if (ch === "{") { st.push(i,); }
    else if (ch === "}") { st.pop(); }
    i++;
  }
  return st;
}

function resolveBinding(src: string, re: RegExp, key: string, seen: Set<string>, pos: number,): Resolved[] | null {
  let at: RegExpExecArray | null = null;
  for (const x of src.matchAll(re,)) { if ((x.index ?? 0) < pos) { at = x as RegExpExecArray; } }
  if (!at) { return null; }
  const owner = openBlocks(src, at.index,).at(-1,) ?? -1;
  if (owner !== -1 && !openBlocks(src, pos,).includes(owner,)) { return null; }
  const next = new Set([...seen, key,],);
  const r = resolveUrl(src, readValue(src, at.index + at[0].length,), next, pos,)?.filter((x,) => pathSafe(x.raw,));
  return r?.length ? r : null;
}

function resolveUrl(src: string, expr: string, seen: Set<string>, pos: number,): Resolved[] | null {
  const e = expr.trim();
  if (!e) { return null; }
  if (isQuoted(e,)) { return [{ raw: e.slice(1, -1,), cond: null, polarity: true, },]; }
  const tri = splitTernary(e,);
  if (tri) {
    const a = resolveUrl(src, tri[1], new Set(seen,), pos,), b = resolveUrl(src, tri[2], new Set(seen,), pos,);
    if (!a?.length || !b?.length || [...a, ...b,].some((x,) => x.cond !== null)) { return null; }
    const m = (xs: Resolved[], polarity: boolean,) => xs.map((x,) => ({ raw: x.raw, cond: tri[0], polarity, }));
    return [...m(a, true,), ...m(b, false,),];
  }
  const parts = splitTop(e, "+",);
  if (parts.length > 1) {
    const rs = parts.map((part,) => resolveUrl(src, part, new Set(seen,), pos,));
    if (rs.some((r,) => !r || r.length !== 1 || r[0]!.cond !== null)) { return null; }
    return [{ raw: rs.map((r,) => r![0]!.raw).join("",), cond: null, polarity: true, },];
  }
  const id = /^[A-Za-z_$][\w$]*$/.exec(e,), field = /^this\.([A-Za-z_$][\w$]*)$/.exec(e,);
  if (!id && !field) { return null; }
  const name = id ? id[0]! : `this.${field![1]}`;
  if (seen.has(name,)) { return null; }
  const re = id ? new RegExp(`\\bconst\\s+${name}\\b(?:\\s*:[^=;]+)?\\s*=\\s*`, "g",) : new RegExp(
    `(?:[{,]\\s*|(?:^|\\n)\\s*(?:(?:private|public|protected|readonly)\\s+)*)${field![1]}\\s*[:=]\\s*`,
    "gm",
  );
  return resolveBinding(src, re, name, seen, pos,);
}

function resolveArg(src: string, expr: string, pos: number,): Resolved[] | null {
  const e = expr.trim(), lit = e.slice(0, skipQuoted(e, 0,),);
  return resolveUrl(src, e, new Set(), pos,) ??
    (isQuoted(lit,) ? [{ raw: lit.slice(1, -1,), cond: null, polarity: true, },] : null);
}

function resolveMethods(win: string,): MethodHit[] | null {
  const mm = /\bmethod\s*:\s*/.exec(win,);
  if (!mm) { return [{ method: "GET", cond: null, polarity: true, },]; }
  const out = resolveUrl(win, readValue(win, mm.index + mm[0].length,), new Set(), win.length,)
    ?.map((v,) => ({ method: v.raw.toUpperCase(), cond: v.cond, polarity: v.polarity, }));
  return out?.every((x,) => HTTP_METHODS[x.method]) ? out : null;
}

/** Extract fetch-shaped calls from one TS/JS source string (exported for tests). */
export function extractTsCalls(src: string, rel: string,): FeCall[] {
  const out: FeCall[] = [];
  TS_CALL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TS_CALL_RE.exec(src,)) !== null) {
    const helper = m[1] ?? "";
    const args = splitArgs(src, m.index + m[0].length - 1,);
    const win = callExtent(src, m.index,);
    let urls: Resolved[] | null;
    let methods: MethodHit[] | null;
    if (helper === "fetchWorldJson") {
      const paths = args[1] ? resolveArg(src, args[1], m.index,) : null;
      urls = paths?.map((p,) => ({ ...p, raw: `/api/v1/worlds/:worldId${p.raw}`, })) ?? null;
      methods = [{ method: "GET", cond: null, polarity: true, },];
    } else {
      urls = args[0] ? resolveArg(src, args[0], m.index,) : null;
      methods = resolveMethods(win,);
    }
    if (!urls?.length || !methods?.length) { continue; }
    const pairs = urls.flatMap((u,) => {
      const ms = u.cond === null
        ? methods
        : methods.filter((mt,) => mt.cond === null || (mt.cond === u.cond && mt.polarity === u.polarity));
      return ms.map((mt,) => ({ raw: u.raw, method: mt.method, }));
    },);
    if (pairs.length === 0) { continue; }
    const bm = /JSON\.stringify\(\{([^}]*)\}/.exec(win,);
    const bodyKeys = bm ? [...bm[1].matchAll(/(\w+)\s*:/g,),].map((k,) => k[1] ?? "").filter(Boolean,) : [];
    const emitted = new Set<string>();
    for (const { raw, method, } of pairs) {
      const key = `${raw}\0${method}`;
      if (!raw.includes("/api",) || /^https?:/.test(raw,) || emitted.has(key,)) { continue; }
      emitted.add(key,);
      out.push(feCall(method, raw, rel, lineOf(src, m.index,), bodyKeys,),);
    }
  }
  return out;
}

/** Collect API calls across the FE directories. */
export function scanFe(): FeCall[] {
  const out: FeCall[] = [];
  for (const d of FE_DIRS) {
    for (const f of walk(path.join(ROOT, d,), [".ts", ".html",],)) {
      const src = readFileSync(f, "utf8",);
      const rel = path.relative(ROOT, f,);
      if (f.endsWith(".html",)) {
        const re = /hx-(get|post|put|patch|delete)\s*=\s*"([^"]+)"/gi;
        let m: RegExpExecArray | null;
        while ((m = re.exec(src,)) !== null) {
          const raw = m[2] ?? "";
          if (!raw.startsWith("/",)) { continue; }
          out.push(feCall((m[1] ?? "get").toUpperCase(), raw, rel, lineOf(src, m.index,), [],),);
        }
        continue;
      }
      out.push(...extractTsCalls(src, rel,),);
    }
  }
  return out;
}
