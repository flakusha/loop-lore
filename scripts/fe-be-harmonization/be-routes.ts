// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Backend route collection: literal Elysia registrations plus the known
 * dynamic producers (createEntityRoutes factory, inviteRoutes factory,
 * memory-carry plugin, server/handler.ts manual room-ICE dispatch).
 */

import { readdirSync, readFileSync, } from "node:fs";
import path from "node:path";
import { expandEntityFactories, } from "./entity-factory";
import { type BeRoute, callExtent, lineOf, norm, ROOT, walk, } from "./shared";

export { expandEntityFactories, };

const BE_SCAN_DIRS = ["src/routes", "src", "plugins", "packages/assets", "packages/plugins",];
const BE_EXTRA_FILES = new Set(["src/elysia-app.ts", "src/server/handler.ts",],);
const BE_FILE_RE = /(routes?|controller)(?:[-_][\w-]+)?\.ts$/i;
const TEST_FILE_RE = /\.test\.ts$/;
const ELYSIA_IMPORT_RE = /from "elysia"/;
/**
 * Whether a `src/**` file is scanned for registrations. Path rules first
 * (`/routes/` dir, explicit extras, route/controller filename). The fallback
 * is content-based: size-gate splits (`controller-admin.ts`) and hand-named
 * plugins (`agent/api/*.ts`, `inference/routes.ts`) register routes under
 * filenames no pattern predicts, but every one of them imports Elysia. Test
 * files outside `/routes/` stay out so a fixture registration (a test's
 * `new Elysia().get("/fixture/...")`) never counts as a backend route.
 * @param p - absolute file path
 * @param src - file contents
 * @returns true when the file is scanned for registrations
 */
export function isBeFile(p: string, src: string,): boolean {
  if (p.includes("/routes/",)) { return true; }
  const rel = path.relative(ROOT, p,);
  if (BE_EXTRA_FILES.has(rel,)) { return true; }
  if (BE_FILE_RE.test(path.basename(p,),)) { return true; }
  return !TEST_FILE_RE.test(p,) && ELYSIA_IMPORT_RE.test(src,);
}

/** String constants usable inside route templates (prefix, R from sibling schemas). */
export function routeConsts(src: string, dir: string, prefix: string,): Map<string, string> {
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

const ROUTE_RECEIVERS: Record<string, true> = {
  app: true,
  routes: true,
  server: true,
  api: true,
  router: true,
  elysia: true,
};

/** Literal route registrations in one file (skips .all catch-alls). */
export function literalBeRoutes(
  src: string,
  rel: string,
  consts: Map<string, string>,
  out: BeRoute[],
): void {
  const re =
    /\.(get|post|put|patch|delete|all)\s*\(\s*(`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[A-Za-z_$][\w$]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src,)) !== null) {
    const verb = ((m[1] ?? "get") as string).toUpperCase();
    if (verb === "ALL") { continue; }
    // Receiver must plausibly be an Elysia chain: a chain continuation (preceded
    // by whitespace or a closing call) or a known route receiver. Rejects
    // collection calls like `acc.get(key)` / `this.routeIndex.get(key)`.
    const recv = /([A-Za-z_$][\w$]*)$/.exec(src.slice(0, m.index,),)?.[1] ?? "";
    if (recv !== "" && ROUTE_RECEIVERS[recv] !== true) { continue; }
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
    // Path must be rooted (or a leading route-param placeholder like `${R}/x`);
    // arbitrary template expressions (`${label(...)}\0...`) are not routes.
    const rootedPlaceholder = /^\$\{[A-Za-z_$][\w$]*\}\//.test(raw,);
    if (!raw.startsWith("/",) && !rootedPlaceholder) { continue; }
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
    const onlyRegistrants = d === "src";
    for (const f of walk(path.join(ROOT, d,), [".ts",],)) {
      if (seen.has(f,)) { continue; }
      // A test file outside /routes/ is never a BE file (see isBeFile): skip
      // its read too — they are a third of the tree.
      if (onlyRegistrants && TEST_FILE_RE.test(f,)) { continue; }
      seen.add(f,);
      const src = readFileSync(f, "utf8",);
      if (!onlyRegistrants || isBeFile(f, src,)) { collectFile(f, src, out,); }
    }
  }
  return out;
}

/** Run every literal and dynamic expander over one scanned file. */
function collectFile(f: string, src: string, out: BeRoute[],): void {
  const rel = path.relative(ROOT, f,);
  const prefix = /prefix\s*=\s*"([^"]+)"/.exec(src,)?.[1] ?? "/api";
  const consts = routeConsts(src, path.dirname(f,), prefix,);
  // Entity-factory files destructure `const { withIdPath, basePath } = entityPaths(...)`.
  // Resolve those names so ${withIdPath}/carry etc. route templates expand correctly.
  const ecfg = /parentPrefix:\s*"([^"]+)"[\s\S]{0,200}?parentParam:\s*"([^"]+)"[\s\S]{0,200}?entityPath:\s*"([^"]+)"/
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
  expandRoomIceDispatch(src, rel, out,);
}
/** Expand the room ICE dispatch in `server/handler.ts`: a manual pre-Elysia
 * dispatch (`room.isIce(request)` -> gateway.handleRoomIce) serving
 * `GET ROOM_ICE_PATH` from signaling.ts — invisible to literal scanning. */
function expandRoomIceDispatch(src: string, rel: string, out: BeRoute[],): void {
  if (rel !== "src/server/handler.ts") { return; }
  const iceIdx = src.indexOf("isIce(request",);
  if (iceIdx < 0 || !src.includes("handleRoomIce",)) { return; }
  const signaling = readFileSync(path.join(ROOT, "src/remote-media/room/signaling.ts",), "utf8",);
  const icePath = /ROOM_ICE_PATH\s*=\s*"([^"]+)"/.exec(signaling,)?.[1];
  if (!icePath) { return; }
  out.push({
    method: "GET",
    path: norm(icePath,),
    raw: icePath.slice(0, 90,),
    file: rel,
    line: lineOf(src, iceIdx,),
    bodySchema: null,
    querySchema: null,
  },);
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
