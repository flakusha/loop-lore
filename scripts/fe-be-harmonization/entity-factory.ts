// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Entity-route factory expansion: resolves createEntityRoutes configs
 * (inline, helper-configured, or variable-configured) into CRUD routes.
 */

import { readFileSync, } from "node:fs";
import path from "node:path";
import { type BeRoute, callExtent, lineOf, norm, } from "./shared";

/** Balanced `{...}` slice starting at `start` (strings/templates skipped). */
function balancedBraces(src: string, start: number,): string | null {
  if (src[start] !== "{") { return null; }
  let depth = 0;
  let quote = "";
  for (let i = start; i < src.length; i++) {
    const ch = src[i] ?? "";
    if (quote) {
      if (ch === "\\") {
        i++;
        continue;
      }
      if (ch === quote) { quote = ""; }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") { depth++; }
    else if (ch === "}") {
      depth--;
      if (depth === 0) { return src.slice(start, i + 1,); }
    }
  }
  return null;
}

const CONFIG_ID_KEYS = ["parentPrefix", "parentParam", "entityPath",] as const;

/** Literal EntityConfig fields present in a config object/call-args slice. */
function configFields(text: string,): Partial<Record<typeof CONFIG_ID_KEYS[number], string>> {
  const out: Partial<Record<typeof CONFIG_ID_KEYS[number], string>> = {};
  for (const key of CONFIG_ID_KEYS) {
    const v = new RegExp(`\\b${key}\\s*:\\s*"([^"]+)"`,).exec(text,)?.[1];
    if (v) { out[key] = v; }
  }
  return out;
}

/** Source of a sibling module that exports `name` (resolved from a named import). */
function importedModuleSource(name: string, src: string, dir: string,): string | null {
  if (!dir) { return null; }
  for (const im of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/g,)) {
    const names = (im[1] ?? "").split(",",).map((s,) => s.trim().split(/\s+as\s+/,)[0]?.trim());
    if (!names.includes(name,)) { continue; }
    const spec = im[2] ?? "";
    if (!spec.startsWith(".",)) { continue; }
    const base = path.resolve(dir, spec,);
    for (const cand of [base, `${base}.ts`, path.join(base, "index.ts",),]) {
      try {
        return readFileSync(cand, "utf8",);
      } catch { /* keep probing */ }
    }
  }
  return null;
}

/** Body of a local/imported `export function name(...) { ... }` config helper. */
function helperFunctionBody(name: string, src: string, dir: string,): string | null {
  const extract = (fileSrc: string,): string | null => {
    const m = new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`,).exec(fileSrc,);
    if (!m) { return null; }
    const head = callExtent(fileSrc, m.index,);
    const open = fileSrc.indexOf("{", m.index + head.length,);
    return open < 0 ? null : balancedBraces(fileSrc, open,);
  };
  return extract(src,) ?? (() => {
    const sib = importedModuleSource(name, src, dir,);
    return sib ? extract(sib,) : null;
  })();
}

/** Initializer slice for `const name = ...` in the same file. */
function variableInitializer(src: string, name: string,): string | null {
  const m = new RegExp(`\\bconst\\s+${name}\\b[^=\\n]*=\\s*`,).exec(src,);
  if (!m) { return null; }
  const start = m.index + m[0].length;
  if (src[start] === "{") { return balancedBraces(src, start,); }
  if (/^[A-Za-z_$][\w$]*\s*\(/.test(src.slice(start,),)) { return callExtent(src, start,); }
  return null;
}

interface EntityFactoryConfig {
  parentPrefix: string;
  parentParam: string;
  entityPath: string;
}

/** Resolve the EntityConfig passed to a createEntityRoutes call. */
function resolveEntityFactoryConfig(call: string, src: string, dir: string,): EntityFactoryConfig | null {
  const args = call.slice(call.indexOf("(",) + 1,);
  const direct = configFields(args,);
  if (direct.parentPrefix && direct.parentParam && direct.entityPath) {
    return { parentPrefix: direct.parentPrefix, parentParam: direct.parentParam, entityPath: direct.entityPath, };
  }
  // Config-helper call: createEntityRoutes(loreEntryConfig({...}), ...).
  const helperCall = /^\s*([A-Za-z_$][\w$]*)\s*\(\s*\{/.exec(args,);
  if (helperCall && helperCall[1] !== "createEntityRoutes") {
    const body = helperFunctionBody(helperCall[1]!, src, dir,);
    const bodyFields = body ? configFields(body,) : {};
    const parentPrefix = direct.parentPrefix ?? bodyFields.parentPrefix;
    const parentParam = direct.parentParam ?? bodyFields.parentParam;
    const entityPath = direct.entityPath ?? bodyFields.entityPath;
    if (parentPrefix && parentParam && entityPath) { return { parentPrefix, parentParam, entityPath, }; }
  }
  // Config variable: createEntityRoutes(entityConfig as never, ...).
  const varRef = /^\s*([A-Za-z_$][\w$]*)\b/.exec(args,);
  if (varRef) {
    const init = variableInitializer(src, varRef[1]!,);
    if (init) {
      if (init.startsWith("{",)) {
        const f = configFields(init,);
        if (f.parentPrefix && f.parentParam && f.entityPath) {
          return { parentPrefix: f.parentPrefix, parentParam: f.parentParam, entityPath: f.entityPath, };
        }
      } else if (/^[A-Za-z_$][\w$]*\s*\(/.test(init,)) {
        return resolveEntityFactoryConfig(`createEntityRoutes(${init}`, src, dir,);
      }
    }
  }
  return null;
}

/** Expand createEntityRoutes({parentPrefix, parentParam, entityPath}) into CRUD.
 * Resolves entityPath through config helpers (e.g. loreEntryConfig) and
 * config variables so registrations not written inline stay visible. */
export function expandEntityFactories(src: string, rel: string, out: BeRoute[], dir = "",): void {
  for (const m of src.matchAll(/\bcreateEntityRoutes\s*\(/g,)) {
    const prefixBefore = src.slice(Math.max(0, m.index - 20,), m.index,);
    if (/function\s+$/.test(prefixBefore,)) { continue; }
    const call = callExtent(src, m.index,);
    const cfg = resolveEntityFactoryConfig(call, src, dir,);
    if (!cfg) { continue; }
    const base = `/api/${cfg.parentPrefix}/:${cfg.parentParam}/${cfg.entityPath}`;
    const line = lineOf(src, m.index,);
    const crud: Array<[string, string,]> = [
      ["GET", base,],
      ["POST", base,],
      ["GET", `${base}/:entityId`,],
      ["PUT", `${base}/:entityId`,],
      ["DELETE", `${base}/:entityId`,],
      ["POST", `${base}/batch/delete`,],
    ];
    for (const [method, p,] of crud) {
      out.push({ method, path: norm(p,), raw: p, file: rel, line, bodySchema: null, querySchema: null, },);
    }
  }
}
