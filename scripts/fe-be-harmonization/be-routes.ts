// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Backend route collection: literal Elysia registrations plus the known
 * dynamic producers (createEntityRoutes factory, inviteRoutes factory,
 * memory-carry plugin).
 */

import { readdirSync, readFileSync, } from "node:fs";
import path from "node:path";
import { type BeRoute, callExtent, lineOf, norm, ROOT, walk, } from "./shared";

const BE_SCAN_DIRS = ["src/routes", "src", "plugins", "packages/assets", "packages/plugins",];
const BE_EXTRA_FILES = new Set(["src/elysia-app.ts",],);
const BE_FILE_RE = /(route|controller)\.ts$/i;
function isBeFile(p: string,): boolean {
  if (p.includes("/routes/",)) { return true; }
  const rel = path.relative(ROOT, p,);
  if (BE_EXTRA_FILES.has(rel,)) { return true; }
  return BE_FILE_RE.test(path.basename(p,),);
}

/** String constants usable inside route templates (prefix, R from sibling schemas). */
function routeConsts(src: string, dir: string, prefix: string,): Map<string, string> {
  const consts = new Map<string, string>();
  for (const cm of src.matchAll(/const (\w+) =\s*"([^"]+)"/g,)) {
    consts.set(cm[1] ?? "", cm[2] ?? "",);
  }
  // Template-literal RHS: `const R = \`\${prefix}/rpg\``. resolveRouteConsts
  // (3-pass) substitutes ${...} refs against the const map; capture raw here.
  for (const cm of src.matchAll(/const (\w+) =\s*`([^`]*)`/g,)) {
    const name = cm[1] ?? "";
    if (consts.has(name,)) { continue; }
    consts.set(name, cm[2] ?? "",);
  }
  try {
    const sib = readFileSync(path.join(dir, "schemas.ts",), "utf8",);
    for (const cm of sib.matchAll(/export const (\w+) =\s*"([^"]+)"/g,)) {
      if (!consts.has(cm[1] ?? "",)) { consts.set(cm[1] ?? "", cm[2] ?? "",); }
    }
  } catch { /* no sibling schemas */ }
  // Function-parameter default: `(opts: X, prefix = "/api")` — the dominant pattern
  // across ~50 route files. Without this, ${prefix}/foo templates norm to
  // "/:param/foo" and every such route is misreported as BE-no-FE.
  for (const pm of src.matchAll(/\bprefix\s*=\s*["'](\/[^"']*)["']/g,)) {
    if (!consts.has("prefix",)) { consts.set("prefix", pm[1] ?? prefix,); }
  }
  // ponytail: file-scoped heuristic; per-call param shadowing not modeled.
  consts.set("prefix", consts.get("prefix",) ?? prefix,);
  return consts;
}

/** Expand `${name}` template refs with the route const map (3 passes max). */
function resolveRouteConsts(s: string, consts: Map<string, string>,): string {
  let out = s;
  for (let k = 0; k < 3; k++) {
    const n = out.replace(/\$\{(\w+)\}/g, (mm, name,) => consts.get(name as string,) ?? mm,);
    if (n === out) { break; }
    out = n;
  }
  return out;
}

/** Literal route registrations in one file (skips .all catch-alls). */
function literalBeRoutes(src: string, rel: string, consts: Map<string, string>, out: BeRoute[],): void {
  const re =
    /\.(get|post|put|patch|delete|all)\s*\(\s*(`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[A-Za-z_$][\w$]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src,)) !== null) {
    const verb = ((m[1] ?? "get") as string).toUpperCase();
    if (verb === "ALL") { continue; }
    const arg = m[2] ?? "";
    // Bare identifier: `const R = `${prefix}/rpg/professions`` + `.post(R, ...)`.
    // routeConsts() already captures R; resolve it here. Unknown names (e.g.
    // imported consts) stay invisible, as before.
    const raw = arg.startsWith("`",) || arg.startsWith('"',) || arg.startsWith("'",)
      ? resolveRouteConsts(arg.slice(1, -1,), consts,)
      : consts.has(arg,)
      ? resolveRouteConsts(consts.get(arg,) ?? "", consts,)
      : null;
    if (raw === null) { continue; }
    if (!raw.startsWith("/",) && !raw.includes("${",)) { continue; }
    const win = callExtent(src, m.index,);
    out.push({
      method: verb,
      path: norm(raw,),
      raw: raw.slice(0, 90,),
      file: rel,
      line: lineOf(src, m.index,),
      bodySchema: /body\s*:\s*(\w+)/.exec(win,)?.[1] ?? null,
      querySchema: /query\s*:\s*(\w+)/.exec(win,)?.[1] ?? null,
    },);
  }
}

/** Collect Elysia route registrations across the scan dirs, plus plugin-registered routes. */
export function scanBe(): BeRoute[] {
  const out: BeRoute[] = [];
  const seen = new Set<string>();
  for (const d of BE_SCAN_DIRS) {
    const all = walk(path.join(ROOT, d,), [".ts",],);
    const files = d === "src" ? all.filter(isBeFile,) : all;
    for (const f of files) {
      if (seen.has(f,)) { continue; }
      seen.add(f,);
      const src = readFileSync(f, "utf8",);
      const rel = path.relative(ROOT, f,);
      const prefix = /prefix\s*=\s*"([^"]+)"/.exec(src,)?.[1] ?? "/api";
      const consts = routeConsts(src, path.dirname(f,), prefix,);
      // Entity-factory files destructure `const { withIdPath, basePath } = entityPaths(...)`.
      // Resolve those names so ${withIdPath}/carry etc. route templates expand correctly.
      const ecfg =
        /parentPrefix:\s*"([^"]+)"[\s\S]{0,200}?parentParam:\s*"([^"]+)"[\s\S]{0,200}?entityPath:\s*"([^"]+)"/
          .exec(src,);
      if (ecfg) {
        const basePath = `${prefix}/${ecfg[1]}/:${ecfg[2]}/${ecfg[3]}`;
        const withIdPath = `${basePath}/:entityId`;
        consts.set("basePath", basePath,);
        consts.set("withIdPath", withIdPath,);
      }
      literalBeRoutes(src, rel, consts, out,);
      expandEntityFactories(src, rel, out, path.dirname(f,),);
      expandInviteRoutes(src, rel, consts, out,);
      expandMemoryCarryPlugin(src, rel, consts, out,);
      expandPluginRoutes(src, rel, path.dirname(f,), out,);
    }
  }
  return out;
}

/** Expand plugin-registered routes (`context.registerApiRoute({ method, path })`).
 * Plugins register at runtime via the manifest loader (loader.ts), so the FE
 * checker would otherwise report every plugin FE call as FE-no-BE blocking.
 * Handles literal paths plus module-level `export const X = "..."` names.
 * Unknown indirection (computed paths) stays invisible, as before. */
function expandPluginRoutes(src: string, rel: string, dir: string, out: BeRoute[],): void {
  const consts = new Map<string, string>();
  for (const cm of src.matchAll(/export const (\w+) =\s*"([^"]+)"/g,)) {
    consts.set(cm[1] ?? "", cm[2] ?? "",);
  }
  for (const cm of src.matchAll(/const (\w+) =\s*"([^"]+)"/g,)) {
    if (!consts.has(cm[1] ?? "",)) { consts.set(cm[1] ?? "", cm[2] ?? "",); }
  }
  for (
    const m of src.matchAll(
      /registerApiRoute\(\s*\{[\s\S]{0,400}?method:\s*"(GET|POST|PUT|PATCH|DELETE)"[\s\S]{0,400}?path:\s*(EXPORT_PATH|"[^"]+"|[A-Za-z_$][\w$]*)/g,
    )
  ) {
    const method = (m[1] ?? "GET").toUpperCase();
    const ref = m[2] ?? "";
    const raw = ref.startsWith('"',) ? ref.slice(1, -1,) : consts.get(ref,) ?? siblingPluginConst(dir, ref,);
    if (!raw?.startsWith("/",)) { continue; }
    out.push({
      method,
      path: norm(raw,),
      raw: raw.slice(0, 90,),
      file: rel,
      line: lineOf(src, m.index,),
      bodySchema: null,
      querySchema: null,
    },);
  }
}

/** Sibling-file constant for plugin routes: `plugin.ts` imports `X` from `./routes`. */
function siblingPluginConst(dir: string, name: string,): string | null {
  for (const e of readdirSync(dir,)) {
    if (!e.endsWith(".ts",) || e.endsWith(".test.ts",)) { continue; }
    try {
      const sib = readFileSync(path.join(dir, e,), "utf8",);
      const hit = new RegExp(`(?:export\\s+)?const ${name}\\s*=\\s*"([^"]+)"`,).exec(sib,);
      if (hit?.[1]) { return hit[1]; }
    } catch { /* unreadable sibling */ }
  }
  return null;
}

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
    ];
    for (const [method, p,] of crud) {
      out.push({ method, path: norm(p,), raw: p, file: rel, line, bodySchema: null, querySchema: null, },);
    }
  }
}

/** Expand inviteRoutes({targetPath, revokePath, joinPath}) configs (chat/world invite surfaces). */
function expandInviteRoutes(
  src: string,
  rel: string,
  consts: Map<string, string>,
  out: BeRoute[],
): void {
  if (!src.includes("inviteRoutes({",)) { return; }
  const paths = new Map<string, string>();
  for (const m of src.matchAll(/\b(targetPath|revokePath|joinPath):\s*`([^`]+)`/g,)) {
    paths.set(m[1] ?? "", resolveRouteConsts(m[2] ?? "", consts,),);
  }
  const target = paths.get("targetPath",);
  const revoke = paths.get("revokePath",);
  const join = paths.get("joinPath",);
  if (!target || !revoke || !join) { return; }
  const line = lineOf(src, src.indexOf("inviteRoutes({",),);
  const routes: Array<[string, string,]> = [
    ["POST", target,],
    ["GET", target,],
    ["DELETE", revoke,],
    ["POST", join,],
  ];
  for (const [method, p,] of routes) {
    out.push({ method, path: norm(p,), raw: p, file: rel, line, bodySchema: null, querySchema: null, },);
  }
}

/** Expand the memory-carry plugin's two dynamic paths. */
function expandMemoryCarryPlugin(
  src: string,
  rel: string,
  consts: Map<string, string>,
  out: BeRoute[],
): void {
  if (!src.includes("memoryCarryPlugin",)) { return; }
  const withIdPath = consts.get("withIdPath",);
  const basePath = consts.get("basePath",);
  if (!withIdPath || !basePath) { return; }
  for (const p of [`${withIdPath}/carry`, `${basePath}/carry-except`,]) {
    out.push({ method: "POST", path: norm(p,), raw: p, file: rel, line: 0, bodySchema: null, querySchema: null, },);
  }
}
