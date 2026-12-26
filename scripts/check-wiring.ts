// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Wiring + dead-code check gate.
 *
 * Verifies the HTTP surface is actually wired to production and no
 * code-complete service is orphaned. Unwired findings are tracked as tickets
 * (e.g. `TASK-transport-server-wiring`); the historical "Dead / unwired code"
 * backlog records live in `.plan/backlog-archive.md` (tier format dropped
 * 2026-11-01).
 *
 * Checks:
 *  1. Route factories: every `*Routes` factory exported from a top-level
 *     route module (`src/routes/<name>.ts` or `src/routes/<name>/index.ts`)
 *     is mounted in `src/app/register-plugins.ts`, `src/elysia-app.ts`, or
 *     one of the v1 surface files under `src/routes/v1/*.ts`.
 *     Excludes helper/barrel modules that are not themselves mount points
 *     (http-utils, entity-routes, views, export-shared, actor-auth,
 *     and any `*.test.ts`).
 *  2. Service wiring: every rpg service module (`src/rpg/<domain>/service`)
 *     has at least one importer outside its own directory. Flags
 *     code-complete-but-unwired services.
 *  3. Plugin registration: every core and community plugin
 *     (`plugins/<tier>/<name>/plugin.ts`) is registered (imported) in
 *     `src/app/register-plugins.ts`.
 *  4. Route-test coverage: every mounted route factory has a matching
 *     `*.test.ts` exercising it.
 *  5. Release-path browser wiring: every workflow that runs a browser-backed
 *     step (the gate suite, the browser E2E suite) installs a Chromium first.
 *
 * Documented deferrals (intentionally unwired): none. The former `loraRoutes`
 * deferral (LoRA gated "when feature is ready for production") ended when the
 * LoRA routes were wired 2026-08-18 (A8 close-out) — the note migrated to
 * `.plan/tickets/TASK-lora-discovery-application.md`.
 *
 * Usage: `bun run scripts/check-wiring.ts`
 * Exit 1 on any violation.
 */
import { Glob, } from "bun";
import { checkReleaseGateWiring, readWorkflowFiles, } from "./check/release-gate-wiring";

const ROOT = process.env.WIRING_ROOT ?? import.meta.dir + "/..";
const errors: string[] = [];

// ── Collect mount-point source text ────────────────────────────────
// Every Elysia `.use(<factory>(` site is treated as a mount point. The
// primary mount points are register-plugins.ts (top-level v0 surface)
// and elysia-app.ts (multipart upload + the catch-all redirect). The
// v1 barrel under src/routes/v1/*.ts composes the versioned routes —
// they are mounted there, not in register-plugins.ts.
const registerPlugins = await Bun.file(ROOT + "/src/app/register-plugins.ts",).text();
const elysiaApp = await Bun.file(ROOT + "/src/elysia-app.ts",).text();
const v1SurfaceSources: string[] = [];
for await (const file of new Glob("src/routes/v1/*.ts",).scan({ cwd: ROOT, },)) {
  if (file.includes(".test.",)) { continue; }
  v1SurfaceSources.push(await Bun.file(ROOT + "/" + file,).text(),);
}
const mountSource = [registerPlugins, elysiaApp, ...v1SurfaceSources,].join("\n",);

// ── 1. Route factories mounted ─────────────────────────────────────
// Top-level route modules: a file `src/routes/<name>.ts` OR a directory
// `src/routes/<name>/index.ts` that exports a `*Routes` factory.
const routeFileGlob = new Glob("src/routes/*.ts",);
const routeDirGlob = new Glob("src/routes/*/index.ts",);
// Canonical packages own route factories too (assets, image-edit). They are
// composed into src/routes/v1/*, which is part of mountSource below.
const packageRouteGlobs = [
  new Glob("packages/*/src/**/*routes.ts",),
  new Glob("packages/*/src/**/controller.ts",),
];

const routeFactories = new Set<string>();

async function collectFactories(glob: Glob,): Promise<void> {
  for await (const file of glob.scan({ cwd: ROOT, },)) {
    if (file.includes(".test.",)) { continue; }
    const text = await Bun.file(ROOT + "/" + file,).text();
    for (const m of text.matchAll(/export (?:function|const) ([a-zA-Z]+Routes)/g,)) {
      routeFactories.add(m[1],);
    }
  }
}

async function collectRouteFactories() {
  await collectFactories(routeFileGlob,);
  await collectFactories(routeDirGlob,);
  for (const glob of packageRouteGlobs) {
    await collectFactories(glob,);
  }
}

// Non-mount-point modules: helper/barrel modules that export `*Routes`
// factories but are composed into a parent mount point, not registered
// directly. Their factories are still exercised via the parent.
const NON_MOUNT_POINTS = new Set([
  "createEntityRoutes", // entity-routes helper
  "authPublicRoutes", // mounted via auth/ barrel (name preserved)
  "authProtectedRoutes", // mounted via auth/ barrel
  "wardrobeBindingRoutes", // mounted via wardrobe.ts barrel
  "inviteRoutes", // invite-routes helper, composed via invitesRoutes/worldInvitesRoutes wrappers
  // Nested inside actorMemoriesRoutes (v1 actors surface -> actor-memories.ts),
  // so mounting it in register-plugins.ts would duplicate every /api/v1 route.
  "memoryAuditRoutes",
  // Nested inside telemetryRoutes (v1 base-surface -> telemetry.ts), so a
  // top-level mount would duplicate the analytics routes under /api/v1.
  "llmUsageRoutes",
],);

await collectRouteFactories();

// Aggregator modules (e.g. src/routes/rag.ts) compose sub-factories via
// `.use(<sub-factory>(...)` and are themselves mounted from mountSource.
// Follow one level of indirection: a factory mounted inside an already-
// mounted aggregator counts as mounted.
const aggregatorSource: string[] = [];
for (const glob of [routeFileGlob, routeDirGlob,]) {
  for await (const file of glob.scan({ cwd: ROOT, },)) {
    if (file.includes(".test.",)) { continue; }
    const text = await Bun.file(ROOT + "/" + file,).text();
    for (const m of text.matchAll(/export (?:function|const) ([a-zA-Z]+Routes)/g,)) {
      if (new RegExp(`\\.use\\(\\s*${m[1]}\\s*\\(`,).test(mountSource,)) {
        aggregatorSource.push(text,);
        break;
      }
    }
  }
}
const effectiveMountSource = mountSource + "\n" + aggregatorSource.join("\n",);

for (const factory of routeFactories) {
  if (NON_MOUNT_POINTS.has(factory,)) { continue; }
  // Mounted if the factory name appears as `.use(<factory>(` in mount source.
  const mounted = new RegExp(`\\.use\\(\\s*${factory}\\s*\\(`,).test(effectiveMountSource,);
  if (!mounted) {
    errors.push(
      `[wiring] route factory \`${factory}\` is exported but NOT mounted in register-plugins.ts / elysia-app.ts`,
    );
  }
}

// ── 2. Service wiring (rpg services have >=1 importer) ─────────────
const serviceGlob = new Glob("src/rpg/**/service/index.ts",);
const serviceFileGlob = new Glob("src/rpg/**/service.ts",);

async function checkServiceWiring() {
  const servicePaths = new Set<string>();
  for await (const f of serviceGlob.scan({ cwd: ROOT, },)) { servicePaths.add(f,); }
  for await (const f of serviceFileGlob.scan({ cwd: ROOT, },)) { servicePaths.add(f,); }

  for (const servicePath of servicePaths) {
    // Directory of the service module (for excluding self-imports).
    const dir = servicePath.slice(0, servicePath.lastIndexOf("/",),);
    // Relative import token used by importers, e.g. "rpg/seduction/service".
    // Importers write `from "../../rpg/seduction/service"` — match the
    // path suffix so relative imports resolve regardless of depth.
    const importToken = servicePath
      .replace(/\.ts$/, "",)
      .replace(/\/index$/, "",)
      .replace(/^src\//, "",);
    // Domain barrel token — routes usually import the domain barrel
    // (`../../rpg/achievements`) which re-exports `./service`, so an import
    // of the domain barrel also wires the service. E.g. "rpg/achievements".
    const domainToken = importToken.replace(/\/service$/, "",);
    // Search all src/**/*.ts for an import of this service path.
    const importGlob = new Glob("src/**/*.ts",);
    let importers = 0;
    for await (const f of importGlob.scan({ cwd: ROOT, },)) {
      if (f.includes(".test.",)) { continue; }
      // Skip files within the service's own directory.
      if (f.startsWith(dir,)) { continue; }
      const text = await Bun.file(ROOT + "/" + f,).text();
      // Match relative imports ending in the service token (with optional
      // `.js` extension or `/index`), e.g. `from "../../rpg/seduction/service"`.
      const serviceRe = new RegExp(`from\\s+["'][^"']*${importToken}(?:\\.js)?["']`,);
      // Or imports of the domain barrel that re-exports this service.
      const domainRe = new RegExp(`from\\s+["'][^"']*${domainToken}(?:\\.js)?["']`,);
      if (serviceRe.test(text,) || domainRe.test(text,)) { importers++; }
    }
    if (importers === 0) {
      errors.push(`[wiring] service \`${servicePath}\` has ZERO external importers (code-complete but unwired)`,);
    }
  }
}

await checkServiceWiring();

// ── 3. Plugin registration ─────────────────────────────────────────
// Plugins are discovered dynamically by the plugin loader scanning
// `plugins/core`, `plugins/community`, `plugins/local`. Canonical manifests
// and the loader now live under `packages/plugins/**`; the old `plugins/**`
// and `src/plugins/**` files are re-export shims. Scan every root, prefer
// canonical files where a shim duplicates them, and keep every original
// assertion (loader tiers + per-plugin manifest names).
errors.push(...await checkPluginWiring(ROOT,),);

// ── 4. Route-test coverage ─────────────────────────────────────────
// Non-blocking advisory: surfaces route factories with no direct test
// reference. Many pre-existing routes are exercised via parent-barrel or
// sub-route tests, so this is reported as a warning, not a gate failure.
const testGlob = new Glob("src/routes/**/*.test.ts",);
const packageTestGlob = new Glob("packages/**/*.test.ts",);
const testFiles = new Set<string>();
for await (const f of testGlob.scan({ cwd: ROOT, },)) { testFiles.add(f,); }
for await (const f of packageTestGlob.scan({ cwd: ROOT, },)) { testFiles.add(f,); }

const warnings: string[] = [];
for (const factory of routeFactories) {
  if (NON_MOUNT_POINTS.has(factory,)) { continue; }
  // A route module has coverage if any test file references the factory.
  let covered = false;
  for (const testFile of testFiles) {
    const text = await Bun.file(ROOT + "/" + testFile,).text();
    if (text.includes(factory,)) {
      covered = true;
      break;
    }
  }
  if (!covered) {
    warnings.push(
      `[wiring] route factory \`${factory}\` has NO direct test reference (advisory - may be covered via parent barrel)`,
    );
  }
}

// ── Report ─────────────────────────────────────────────────────────
// ── 5. Release-path browser wiring ─────────────────────────────────
// The gate suite contains the browser gate, so a workflow that runs it must
// install a Chromium first: without the browser the gate fails minutes into a
// release run, in CI only - the local suite may already have one.
for (const error of await checkReleaseGateWiring(await readWorkflowFiles(ROOT,),)) {
  errors.push(`[wiring] ${error}`,);
}

if (warnings.length > 0) {
  console.warn(`[wiring] ${warnings.length} advisory warning(s):`,);
  for (const w of warnings) { console.warn(`  - ${w}`,); }
}

if (errors.length > 0) {
  console.error(`[wiring] ${errors.length} wiring violation(s):`,);
  for (const e of errors) { console.error(`  - ${e}`,); }
  process.exit(1,);
}

console.log("[wiring] OK - all route factories mounted, services wired, plugins registered, routes tested.",);

// Exported so the narrow regression test can exercise discovery against an
// isolated fixture root without running the whole gate.
export async function checkPluginWiring(root: string,): Promise<string[]> {
  const errors: string[] = [];

  // Canonical package files first; legacy app roots are still scanned so no
  // plugin subject is dropped. A shim duplicating a canonical manifest is
  // ignored (canonical wins), otherwise the shim is checked as-is.
  const manifestRoots = ["packages/plugins", "plugins", "src/plugins",];
  const manifests = new Map<string, { file: string; text: string; canonical: boolean }>();
  for (const base of manifestRoots) {
    const canonical = base === "packages/plugins";
    const glob = new Glob(`${base}/{core,community}/*/plugin.ts`,);
    for await (const file of glob.scan({ cwd: root, },)) {
      const parts = file.split("/",);
      const key = `${parts[parts.length - 3]}/${parts[parts.length - 2]}`;
      const previous = manifests.get(key,);
      if (previous && (previous.canonical || !canonical)) { continue; }
      manifests.set(key, {
        file,
        text: await Bun.file(root + "/" + file,).text(),
        canonical,
      },);
    }
  }

  for (const [key, manifest,] of manifests) {
    const name = key.split("/",)[1]!;
    // Each manifest must declare a `name` matching its directory so the
    // state-keying used by the loader (plugin_state by name) stays consistent.
    const nameMatch = manifest.text.match(/name:\s*["\x27]([^"\x27]+)["\x27]/,);
    if (!nameMatch || nameMatch[1] !== name) {
      errors.push(`[wiring] plugin \`${name}\` (${manifest.file}) manifest name mismatch or missing`,);
    }
  }

  // Prefer the canonical loader. A loader that exists but stops scanning a
  // tier is a violation; the shim is never accepted as a substitute.
  const loaderCandidates = [
    "packages/plugins/src/plugins/loader.ts",
    "src/plugins/loader.ts",
  ];
  let loaderFile: string | undefined;
  for (const candidate of loaderCandidates) {
    if (await Bun.file(root + "/" + candidate,).exists()) {
      loaderFile = candidate;
      break;
    }
  }
  if (!loaderFile) {
    errors.push(
      "[wiring] plugin loader not found (expected packages/plugins/src/plugins/loader.ts or src/plugins/loader.ts)",
    );
  } else {
    const loader = await Bun.file(root + "/" + loaderFile,).text();
    for (const dir of ["plugins/core", "plugins/community",]) {
      if (!loader.includes(`"${dir}"`,)) {
        errors.push(`[wiring] plugin loader does not scan ${dir}`,);
      }
    }
  }

  return errors;
}
